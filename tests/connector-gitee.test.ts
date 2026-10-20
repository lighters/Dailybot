import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_BODY_CHARACTERS,
  ConnectorError,
  type ConnectorReadTool,
  type ConnectorWriteTool,
  markerComment,
} from '../src/connectors/framework/contract.js';
import { createConnectorHttp, type ConnectorFetch } from '../src/connectors/framework/http.js';
import { giteePlugin } from '../src/connectors/plugins/gitee/index.js';

const TOKEN = 'test-token';
const REPO = 'acme/widgets';
const MARKER = 'dailybot:action-1';
const SINCE = '2026-10-20T00:00:00Z';

type Fixture = Record<string, unknown>;
function fixture(name: string): Fixture {
  const url = new URL(`./fixtures/connector-gitee/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Fixture;
}

interface Seen {
  method: string;
  url: URL;
  body: Record<string, unknown> | undefined;
}
type Route = (request: Seen) => unknown;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fake Gitee: routes on "METHOD /path" (path without /api/v5) and records every request. */
function gitee(routes: Record<string, Route | { status: number }>) {
  const seen: Seen[] = [];
  const fetch: ConnectorFetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const text = typeof init?.body === 'string' ? init.body : undefined;
    const request: Seen = { method, url, body: text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>) };
    seen.push(request);
    const route = routes[`${method} ${url.pathname.replace(/^\/api\/v5/u, '')}`];
    if (route === undefined) return json({ message: 'Not Found' }, 404);
    if (typeof route === 'object') return json({ message: 'error' }, route.status);
    return json(route(request));
  };
  const http = createConnectorHttp(giteePlugin.manifest, TOKEN, fetch);
  return { http, seen };
}

function readTool(name: string): ConnectorReadTool {
  const tool = giteePlugin.readTools.find(candidate => candidate.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool;
}

function writeTool(name: string): ConnectorWriteTool {
  const tool = giteePlugin.writeTools.find(candidate => candidate.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool;
}

async function failure(promise: Promise<unknown>): Promise<ConnectorError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ConnectorError) return error;
    throw error;
  }
  throw new Error('expected a ConnectorError');
}

function issues(count: number): Fixture[] {
  return Array.from({ length: count }, (_, index) => ({
    ...fixture('issue'),
    number: `I${index}`,
    html_url: `https://gitee.com/acme/widgets/issues/I${index}`,
  }));
}

describe('gitee connector plugin', () => {
  it('declares the manifest with the token in the access_token query parameter', () => {
    const { manifest } = giteePlugin;
    expect(manifest.id).toBe('gitee');
    expect(manifest.apiBase).toBe('https://gitee.com/api/v5');
    expect(manifest.auth.placement).toEqual({ kind: 'query', name: 'access_token' });
    expect(manifest.auth.tokenField).toBe('token');
    expect(manifest.auth.fields).toEqual([expect.objectContaining({ key: 'token', sensitive: true, required: true })]);
    expect(manifest.auth.scopesHint).toContain('issues');
    expect(manifest.resource).toEqual({ kind: 'repository', label: '仓库' });
    const tools = [...giteePlugin.readTools, ...giteePlugin.writeTools];
    for (const tool of tools) expect(tool.parameters).toHaveProperty('properties.repo');
  });

  it('verifies the token through /user and returns the account', async () => {
    const { http, seen } = gitee({ 'GET /user': () => fixture('user') });
    expect(await giteePlugin.verify(http)).toEqual({
      login: 'acme-bot',
      name: 'Acme 机器人',
      avatarUrl: 'https://gitee.com/assets/no_portrait.png',
    });
    expect(seen[0].url.searchParams.get('access_token')).toBe(TOKEN);
    expect(seen[0].url.host).toBe('gitee.com');
  });

  it('pages the repositories and reports more when a full page came back', async () => {
    const full = Array.from({ length: 50 }, (_, index) => ({ ...fixture('repo'), full_name: `acme/repo-${index}` }));
    const { http, seen } = gitee({
      'GET /user/repos': request => (request.url.searchParams.get('page') === '1' ? full : [fixture('repo')]),
    });
    const first = await giteePlugin.listResources(http, 1);
    expect(first.hasMore).toBe(true);
    expect(first.items).toHaveLength(50);
    const second = await giteePlugin.listResources(http, 2);
    expect(second).toEqual({
      items: [{ id: 'acme/widgets', name: 'acme/widgets', private: true, url: 'https://gitee.com/acme/widgets' }],
      hasMore: false,
    });
    expect(Object.fromEntries(seen[1].url.searchParams)).toMatchObject({ per_page: '50', page: '2', sort: 'updated' });
  });

  it('lists issues with the mapped state, the limit and truncated when more existed', async () => {
    const { http, seen } = gitee({ 'GET /repos/acme/widgets/issues': () => issues(6) });
    const result = await readTool('gitee_list_issues').execute(
      { repo: REPO, state: 'all', since: '2026-10-01T00:00:00Z', limit: 5 },
      { http, repo: REPO }
    );
    const query = seen[0].url.searchParams;
    expect(query.get('state')).toBe('all');
    expect(query.get('since')).toBe('2026-10-01T00:00:00Z');
    expect(query.get('access_token')).toBe(TOKEN);
    expect(result.items).toHaveLength(5);
    expect(result.truncated).toBe(true);
    expect(result.urls[0]).toBe('https://gitee.com/acme/widgets/issues/I0');
    expect(result.items[0]).toEqual({
      number: 'I0',
      title: '按钮颜色不对',
      state: 'progressing',
      assignee: 'lin',
      labels: ['bug', 'ui'],
      updatedAt: '2026-10-18T10:30:00+08:00',
      url: 'https://gitee.com/acme/widgets/issues/I0',
    });
  });

  it('lists open issues by default and is not truncated when everything fit', async () => {
    const { http, seen } = gitee({ 'GET /repos/acme/widgets/issues': () => issues(2) });
    const result = await readTool('gitee_list_issues').execute({ repo: REPO }, { http, repo: REPO });
    expect(seen[0].url.searchParams.get('state')).toBe('open');
    expect(result.items).toHaveLength(2);
    expect(result.truncated).toBe(false);
  });

  it('gets an issue with a clipped body and at most the requested comments', async () => {
    const long = '长'.repeat(CONNECTOR_BODY_CHARACTERS + 10);
    const comments = Array.from({ length: 4 }, (_, index) => ({ ...fixture('comment'), id: index }));
    const { http, seen } = gitee({
      'GET /repos/acme/widgets/issues/I8ABC': () => ({ ...fixture('issue'), body: long }),
      'GET /repos/acme/widgets/issues/I8ABC/comments': () => comments,
    });
    const result = await readTool('gitee_get_issue').execute({ repo: REPO, number: 'I8ABC', comments: 3 }, { http, repo: REPO });
    expect(result.truncated).toBe(true);
    expect(result.urls).toEqual(['https://gitee.com/acme/widgets/issues/I8ABC']);
    const [issue] = result.items as { body: string; comments: unknown[] }[];
    expect(Array.from(issue.body)).toHaveLength(CONNECTOR_BODY_CHARACTERS + 1);
    expect(issue.comments).toHaveLength(3);
    expect(issue.comments[0]).toEqual({ author: 'lin', createdAt: '2026-10-02T11:00:00+08:00', body: '已确认，下周修。' });
    expect(seen[1].url.searchParams.get('per_page')).toBe('4');
  });

  it('gets an issue untruncated when the body and comments fit', async () => {
    const { http } = gitee({
      'GET /repos/acme/widgets/issues/I8ABC': () => fixture('issue'),
      'GET /repos/acme/widgets/issues/I8ABC/comments': () => [fixture('comment')],
    });
    const result = await readTool('gitee_get_issue').execute({ repo: REPO, number: 'I8ABC' }, { http, repo: REPO });
    expect(result.truncated).toBe(false);
    expect(result.items[0]).toMatchObject({ number: 'I8ABC', body: '复现步骤见附件', author: 'zhao', state: 'progressing' });
  });

  it('lists pull requests with author and branches', async () => {
    const { http, seen } = gitee({ 'GET /repos/acme/widgets/pulls': () => [fixture('pull')] });
    const result = await readTool('gitee_list_pulls').execute({ repo: REPO, state: 'closed', limit: 10 }, { http, repo: REPO });
    expect(seen[0].url.searchParams.get('state')).toBe('closed');
    expect(result).toEqual({
      items: [
        {
          number: 12,
          title: '修复按钮颜色',
          state: 'open',
          author: 'lin',
          head: 'fix/button-color',
          base: 'master',
          updatedAt: '2026-10-19T08:00:00+08:00',
          url: 'https://gitee.com/acme/widgets/pulls/12',
        },
      ],
      urls: ['https://gitee.com/acme/widgets/pulls/12'],
      truncated: false,
    });
  });

  it('lists commits with a short sha and the first line of the message', async () => {
    const { http, seen } = gitee({ 'GET /repos/acme/widgets/commits': () => [fixture('commit')] });
    const result = await readTool('gitee_list_commits').execute(
      { repo: REPO, since: '2026-10-18T00:00:00Z' },
      { http, repo: REPO }
    );
    expect(seen[0].url.searchParams.get('since')).toBe('2026-10-18T00:00:00Z');
    expect(result.items).toEqual([
      {
        sha: '3f2a9c1',
        message: '修复按钮颜色',
        author: '林',
        date: '2026-10-19T07:30:00+08:00',
        url: 'https://gitee.com/acme/widgets/commit/3f2a9c1d4e5b6a7980112233445566778899aabb',
      },
    ]);
    expect(result.truncated).toBe(false);
  });

  it('rejects a malformed repo before any request', async () => {
    const { http, seen } = gitee({});
    for (const repo of ['acme', 'acme/widgets/extra', '../widgets', 'acme/wid gets']) {
      const error = await failure(readTool('gitee_list_issues').execute({ repo }, { http, repo }));
      expect(error.kind).toBe('invalid');
      expect(error.message).toBe('仓库格式应为 owner/name');
    }
    expect(seen).toHaveLength(0);
  });

  it('previews a new issue without any request', () => {
    const preview = writeTool('gitee_create_issue').preview({ repo: REPO, title: '新问题', body: '完整正文' });
    expect(preview).toEqual({ target: REPO, title: '新问题', body: '完整正文' });
  });

  it('creates an issue under the owner path with repo in the body and the marker appended once', async () => {
    const created = { ...fixture('issue'), number: 'I9NEW', html_url: 'https://gitee.com/acme/widgets/issues/I9NEW' };
    const { http, seen } = gitee({ 'POST /repos/acme/issues': () => created });
    const receipt = await writeTool('gitee_create_issue').send(
      { repo: REPO, title: '新问题', body: '完整正文', labels: ['bug', 'ui'] },
      { http, repo: REPO, marker: MARKER }
    );
    expect(receipt).toEqual({ id: 'I9NEW', url: 'https://gitee.com/acme/widgets/issues/I9NEW' });
    expect(seen[0].method).toBe('POST');
    expect(seen[0].url.searchParams.get('access_token')).toBe(TOKEN);
    expect(seen[0].body).toEqual({
      repo: 'widgets',
      title: '新问题',
      body: `完整正文\n\n${markerComment(MARKER)}`,
      labels: 'bug,ui',
    });
  });

  it('comments on an issue and returns the comment receipt', async () => {
    const { http, seen } = gitee({ 'POST /repos/acme/widgets/issues/I8ABC/comments': () => fixture('comment') });
    const tool = writeTool('gitee_comment_issue');
    expect(tool.preview({ repo: REPO, number: 'I8ABC', body: '收到' })).toEqual({
      target: `${REPO} #I8ABC`,
      title: '评论 #I8ABC',
      body: '收到',
    });
    const receipt = await tool.send({ repo: REPO, number: 'I8ABC', body: '收到' }, { http, repo: REPO, marker: MARKER });
    expect(receipt).toEqual({ id: '9001', url: 'https://gitee.com/acme/widgets/issues/I8ABC#note_9001' });
    expect(seen[0].body).toEqual({ body: `收到\n\n${markerComment(MARKER)}` });
  });

  it('reconciles a created issue by finding the marker among recent issues', async () => {
    const found = {
      ...fixture('issue'),
      number: 'I9NEW',
      html_url: 'https://gitee.com/acme/widgets/issues/I9NEW',
      body: `完整正文\n\n${markerComment(MARKER)}`,
    };
    const { http, seen } = gitee({ 'GET /repos/acme/widgets/issues': () => [...issues(2), found] });
    const args = { repo: REPO, title: '新问题', body: '完整正文' };
    const receipt = await writeTool('gitee_create_issue').reconcile(args, { http, repo: REPO, marker: MARKER, since: SINCE });
    expect(receipt).toEqual({ id: 'I9NEW', url: 'https://gitee.com/acme/widgets/issues/I9NEW' });
    expect(Object.fromEntries(seen[0].url.searchParams)).toMatchObject({
      state: 'all',
      sort: 'created',
      direction: 'desc',
      per_page: '30',
    });
  });

  it('reconciles to undefined when the listing succeeded without the marker', async () => {
    const { http } = gitee({
      'GET /repos/acme/widgets/issues': () => issues(3),
      'GET /repos/acme/widgets/issues/I8ABC/comments': () => [fixture('comment')],
    });
    const created = await writeTool('gitee_create_issue').reconcile(
      { repo: REPO, title: '新问题', body: '完整正文' },
      { http, repo: REPO, marker: MARKER, since: SINCE }
    );
    expect(created).toBeUndefined();
    const comment = await writeTool('gitee_comment_issue').reconcile(
      { repo: REPO, number: 'I8ABC', body: '收到' },
      { http, repo: REPO, marker: MARKER, since: SINCE }
    );
    expect(comment).toBeUndefined();
  });

  it('reconciles a comment by finding the marker in the issue comments', async () => {
    const mine = { ...fixture('comment'), id: 9100, body: `收到\n\n${markerComment(MARKER)}` };
    const { http } = gitee({ 'GET /repos/acme/widgets/issues/I8ABC/comments': () => [fixture('comment'), mine] });
    const receipt = await writeTool('gitee_comment_issue').reconcile(
      { repo: REPO, number: 'I8ABC', body: '收到' },
      { http, repo: REPO, marker: MARKER, since: SINCE }
    );
    expect(receipt).toEqual({ id: '9100', url: 'https://gitee.com/acme/widgets/issues/I8ABC#note_9100' });
  });

  it('lets a failed reconcile read propagate instead of reporting not created', async () => {
    const { http } = gitee({ 'GET /repos/acme/widgets/issues': { status: 503 } });
    const error = await failure(
      writeTool('gitee_create_issue').reconcile({ repo: REPO, title: 't', body: 'b' }, { http, repo: REPO, marker: MARKER, since: SINCE })
    );
    expect(error.kind).toBe('unavailable');
  });

  it('surfaces a 401 as needs_reauth', async () => {
    const { http } = gitee({ 'GET /user': { status: 401 } });
    expect((await failure(giteePlugin.verify(http))).kind).toBe('needs_reauth');
  });
});
