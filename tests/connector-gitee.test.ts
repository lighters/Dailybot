import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_BODY_CHARACTERS,
  ConnectorError,
  type ConnectorReadTool,
  type ConnectorWriteTool,
  markerComment,
} from '../src/connectors/framework/contract.js';
import { createConnectorHttp, type ConnectorFetch } from '../src/connectors/framework/http.js';
import { ConnectorService } from '../src/connectors/framework/service.js';
import { giteePlugin } from '../src/connectors/plugins/gitee/index.js';
import { APP_RESOURCE_LIMIT } from '../src/contracts/app-source.js';
import { FileCredentials } from '../src/models/credentials.js';
import { ProductStore } from '../src/storage/product-store.js';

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
  return { http, seen, fetch };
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

const PAGE = 100;
const BEFORE_SINCE = '2026-10-19T23:00:00+08:00';
const CREATE_ARGS = { repo: REPO, title: '新问题', body: '完整正文' };
const COMMENT_ARGS = { repo: REPO, number: 'I8ABC', body: '收到' };
const NEWEST = Date.parse('2026-10-20T12:00:00Z');

/** Created after SINCE, newest first: item `offset + i` is `offset + i` minutes older than NEWEST. */
function createdAt(index: number): string {
  return new Date(NEWEST - index * 60_000).toISOString();
}

function createdIssues(count: number, offset = 0): Fixture[] {
  return Array.from({ length: count }, (_, index) => ({
    ...fixture('issue'),
    number: `I${offset + index}`,
    html_url: `https://gitee.com/acme/widgets/issues/I${offset + index}`,
    created_at: createdAt(offset + index),
  }));
}

function createdComments(count: number, offset = 0): Fixture[] {
  return Array.from({ length: count }, (_, index) => ({
    ...fixture('comment'),
    id: offset + index,
    created_at: createdAt(offset + index),
  }));
}

describe('Gitee repository picker', () => {
  const target = 'https://gitee.com/acme/widgets';
  const route = 'GET /repos/acme/widgets';
  const resource = { id: REPO, name: REPO, private: true, url: target };

  it('checks the exact repository for a path, browser link or clone URL and drops query parameters and fragments', async () => {
    const { http, seen } = gitee({ [route]: () => ({ ...fixture('repo'), html_url: target + '?copy=private' }) });
    const inputs = [
      REPO, target, target + '/', target + '.git', target + '?ref=other#readme',
      target + '/issues/I8ABC?from=share#note_1', target + '/pulls/12/#discussion',
    ];
    for (const input of inputs) expect(await giteePlugin.checkResource?.(http, input)).toEqual(resource);
    expect(seen).toHaveLength(inputs.length);
    for (const { method, url } of seen) {
      expect(method).toBe('GET');
      expect(url.origin + url.pathname).toBe('https://gitee.com/api/v5/repos/acme/widgets');
      expect([...url.searchParams]).toEqual([['access_token', TOKEN]]);
      expect(url.hash).toBe('');
    }
  });

  it('does not treat a malformed, off-site or unrelated link as a request for a repository', async () => {
    const { http, seen } = gitee({});
    const invalid = [
      'acme', 'acme/widgets/issues/I8ABC', 'acme/...', './../widgets', 'acme//widgets',
      'http://gitee.com/acme/widgets', 'https://gitee.com.other.test/acme/widgets', 'https://gitee.com:8080/acme/widgets',
      'https://user:pass@gitee.com/acme/widgets', 'https://@gitee.com/acme/widgets', 'https://other.test/acme/widgets',
      'https://gitee.com/other/../acme/widgets', 'https://gitee.com/other/%2e%2e/acme/widgets',
      'https://gitee.com/acme%2Fother/widgets', 'https://gitee.com/acme\\widgets', 'https://gitee.com/acme/\twidgets',
      target + '/issues/new', target + '/pulls/abc', target + '/pulls/0', target + '/issues/I8ABC/extra',
      target + '/tree/main', target + '/settings', target + '/issues', target + '.git/pulls/1',
    ];
    for (const input of invalid) expect(await giteePlugin.checkResource?.(http, input)).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it('requires an exact, usable full_name from the service and excludes malformed ids from lists', async () => {
    const broken = [{}, { full_name: '../widgets' }, { full_name: 'acme/..' }, { full_name: target }];
    const items = [...broken, fixture('repo')];
    const { http } = gitee({ 'GET /user/repos': () => items });
    expect(await giteePlugin.listResources(http, 1)).toEqual({ items: [resource], hasMore: false });
    for (const reply of [...broken, { full_name: 'other/widgets' }, { full_name: 'ACME/widgets' }]) {
      const service = gitee({ [route]: () => reply });
      expect(await giteePlugin.checkResource?.(service.http, target)).toBeUndefined();
    }
  });

  it('does not request or offer a repository id that cannot fit a saved grant', async () => {
    const valid = REPO.padEnd(APP_RESOURCE_LIMIT, 'x');
    const long = valid + 'x';
    const { http, seen } = gitee({
      'GET /user/repos': () => [{ full_name: long }, { full_name: valid }],
      ['GET /repos/' + valid]: () => ({ full_name: valid }),
    });
    await expect(giteePlugin.checkResource?.(http, 'https://gitee.com/' + long)).rejects.toMatchObject({ kind: 'invalid' });
    expect(seen).toEqual([]);
    expect((await giteePlugin.checkResource?.(http, valid))?.id).toBe(valid);
    expect((await giteePlugin.listResources(http, 1)).items.map(item => item.id)).toEqual([valid]);
  });

  it('distinguishes a missing repository from denied access, an expired token and outages', async () => {
    const check = (status: number) => giteePlugin.checkResource?.(gitee({ [route]: { status } }).http, target + '?ref=private');
    expect(await check(404)).toBeUndefined();
    await expect(check(403)).rejects.toMatchObject({ kind: 'forbidden', message: expect.stringContaining('projects') });
    await expect(check(401)).rejects.toMatchObject({ kind: 'needs_reauth' });
    await expect(check(429)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(check(503)).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('checks without granting, revalidates at save, stores only the repository id and revokes offline', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dailybot-gitee-'));
    const store = new ProductStore(':memory:');
    let available = true;
    const { fetch, seen } = gitee({
      'GET /user': () => fixture('user'),
      [route]: () => available ? fixture('repo') : { full_name: 'acme/other' },
    });
    const service = new ConnectorService(store, new FileCredentials(join(dir, 'fake.json')), [giteePlugin], fetch);
    try {
      await service.install('gitee', { token: TOKEN });
      const picked = await service.checkResource('gitee', target + '/issues/I8ABC?share=private');
      expect(picked).toEqual(resource);
      expect(service.grant('bot-1', 'gitee')).toEqual([]);
      available = false;
      await expect(service.setGrant('bot-1', 'gitee', [picked.id])).rejects.toThrow();
      expect(service.grant('bot-1', 'gitee')).toEqual([]);
      available = true;
      await service.setGrant('bot-1', 'gitee', [picked.id]);
      expect(service.grantView('bot-1', 'gitee')).toEqual({ resources: [REPO], titles: { [REPO]: REPO }, writable: [REPO] });
      expect(seen.map(request => request.url.pathname)).toEqual(['/api/v5/user', ...Array(3).fill('/api/v5/repos/acme/widgets')]);
      expect(seen.every(request => request.method === 'GET' && !request.url.href.includes('private'))).toBe(true);
      seen.length = 0;
      expect(await service.setGrant('bot-1', 'gitee', [])).toEqual([]);
      expect(seen).toEqual([]);
    } finally {
      await service.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('gitee connector plugin', () => {
  it('declares the manifest with the token in the access_token query parameter', () => {
    const { manifest } = giteePlugin;
    expect(manifest.id).toBe('gitee');
    expect(manifest.apiBase).toBe('https://gitee.com/api/v5');
    expect(manifest.auth.placement).toEqual({ kind: 'query', name: 'access_token' });
    expect(manifest.auth.tokenField).toBe('token');
    expect(manifest.auth.fields).toEqual([expect.objectContaining({ key: 'token', sensitive: true, required: true })]);
    expect(manifest.auth.scopesHint).toContain('issues');
    expect(manifest.resource).toEqual({
      kind: 'repository', label: '仓库', pasteHint: '仓库、Issue、PR 链接或 owner/repo', exactLookup: true,
    });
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

  it('gets an issue with a clipped body and the newest comments in chronological order', async () => {
    const long = '长'.repeat(CONNECTOR_BODY_CHARACTERS + 10);
    const newestFirst = [4, 3, 2, 1].map(index => ({ ...fixture('comment'), id: index, body: `评论 ${index}` }));
    const { http, seen } = gitee({
      'GET /repos/acme/widgets/issues/I8ABC': () => ({ ...fixture('issue'), body: long }),
      'GET /repos/acme/widgets/issues/I8ABC/comments': () => newestFirst,
    });
    const result = await readTool('gitee_get_issue').execute({ repo: REPO, number: 'I8ABC', comments: 3 }, { http, repo: REPO });
    expect(result.truncated).toBe(true);
    expect(result.urls).toEqual(['https://gitee.com/acme/widgets/issues/I8ABC']);
    const [issue] = result.items as { body: string; comments: { body: string }[] }[];
    expect(Array.from(issue.body)).toHaveLength(CONNECTOR_BODY_CHARACTERS + 1);
    expect(issue.comments.map(comment => comment.body)).toEqual(['评论 2', '评论 3', '评论 4']);
    expect(issue.comments[0]).toEqual({ author: 'lin', createdAt: '2026-10-02T11:00:00+08:00', body: '评论 2' });
    expect(Object.fromEntries(seen[1].url.searchParams)).toMatchObject({ order: 'desc', per_page: '4' });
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

  it('checks one exact Issue without comments or externally authored text, refusing partial or mismatched responses', async () => {
    const read = (data: unknown) => {
      const { http, seen } = gitee({ 'GET /repos/acme/widgets/issues/I8ABC': () => data });
      const result = readTool('gitee_get_issue').execute({ repo: REPO, number: 'I8ABC', stateOnly: true }, { http, repo: REPO });
      return { seen, result };
    };
    const issue = fixture('issue');
    const { seen, result } = read(issue);
    await expect(result).resolves.toEqual({
      items: [{ id: 501, number: 'I8ABC', state: 'progressing' }], urls: [], truncated: false,
    });
    expect(seen.map(request => request.url.pathname)).toEqual(['/api/v5/repos/acme/widgets/issues/I8ABC']);
    for (const change of [
      { id: null }, { id: -5 }, { state: 'custom' }, { number: 'i8abc' }, { html_url: 'https://gitee.com/acme/other/issues/I8ABC' },
      { html_url: 'https://gitee.com/acme/widgets/issues/I8ABD' }, { html_url: 'https://other.example/acme/widgets/issues/I8ABC' },
    ]) {
      await expect(read({ ...issue, ...change }).result).rejects.toMatchObject({ kind: 'invalid' });
    }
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

  it('previews a new issue without any request and lists the labels as a detail', () => {
    const tool = writeTool('gitee_create_issue');
    expect(tool.preview({ repo: REPO, title: '新问题', body: '完整正文' })).toEqual({ target: REPO, title: '新问题', body: '完整正文' });
    expect(tool.preview({ repo: REPO, title: '新问题', body: '完整正文', labels: ['bug', 'ui'] })).toEqual({
      target: REPO,
      title: '新问题',
      body: '完整正文',
      details: ['标签：bug、ui'],
    });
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

  it('treats a created issue reply without number or link as uncertain', async () => {
    for (const reply of [{ html_url: 'https://gitee.com/acme/widgets/issues/I9NEW' }, { number: 'I9NEW' }, {}]) {
      const { http } = gitee({ 'POST /repos/acme/issues': () => reply });
      const args = { repo: REPO, title: '新问题', body: '完整正文' };
      const error = await failure(writeTool('gitee_create_issue').send(args, { http, repo: REPO, marker: MARKER }));
      expect(error.kind).toBe('uncertain');
    }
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

  it('treats a comment reply without an id as uncertain', async () => {
    const { http } = gitee({ 'POST /repos/acme/widgets/issues/I8ABC/comments': () => ({ body: '收到' }) });
    const args = { repo: REPO, number: 'I8ABC', body: '收到' };
    const error = await failure(writeTool('gitee_comment_issue').send(args, { http, repo: REPO, marker: MARKER }));
    expect(error.kind).toBe('uncertain');
  });

  it('reconciles a created issue found on a later page of the creator issues since the send', async () => {
    const found = { ...createdIssues(1, 200)[0], body: `完整正文\n\n${markerComment(MARKER)}` };
    const { http, seen } = gitee({
      'GET /user': () => fixture('user'),
      'GET /repos/acme/widgets/issues': request =>
        request.url.searchParams.get('page') === '1' ? createdIssues(PAGE) : [found, ...createdIssues(3, 201)],
    });
    const receipt = await writeTool('gitee_create_issue').reconcile(CREATE_ARGS, { http, repo: REPO, marker: MARKER, since: SINCE });
    expect(receipt).toEqual({ id: 'I200', url: 'https://gitee.com/acme/widgets/issues/I200' });
    expect(seen.map(request => request.url.pathname)).toEqual([
      '/api/v5/user',
      '/api/v5/repos/acme/widgets/issues',
      '/api/v5/repos/acme/widgets/issues',
    ]);
    expect(Object.fromEntries(seen[2].url.searchParams)).toMatchObject({
      state: 'all',
      creator: 'acme-bot',
      // Five minutes earlier than the send: our clock may run ahead of Gitee's.
      since: '2026-10-19T23:55:00.000Z',
      sort: 'created',
      direction: 'desc',
      per_page: String(PAGE),
      page: '2',
    });
  });

  it('still finds an issue Gitee stamped before our clock said the send happened', async () => {
    const early = { ...fixture('issue'), number: 'ISKEW', body: `正文\n\n<!-- ${MARKER} -->`, created_at: '2026-10-19T23:58:00Z' };
    const { http } = gitee({ 'GET /user': () => fixture('user'), 'GET /repos/acme/widgets/issues': () => [early] });
    const result = await writeTool('gitee_create_issue').reconcile(CREATE_ARGS, { http, repo: REPO, marker: MARKER, since: SINCE });
    expect(result).toEqual(expect.objectContaining({ id: 'ISKEW' }));
  });

  it('reconciles a created issue as absent when the listing ended without the marker', async () => {
    const { http } = gitee({ 'GET /user': () => fixture('user'), 'GET /repos/acme/widgets/issues': () => createdIssues(3) });
    const result = await writeTool('gitee_create_issue').reconcile(CREATE_ARGS, { http, repo: REPO, marker: MARKER, since: SINCE });
    expect(result).toBe('absent');
  });

  it('reconciles a created issue as absent when a full page reaches back before the send', async () => {
    const page = [...createdIssues(PAGE - 1), { ...fixture('issue'), number: 'IOLD', created_at: BEFORE_SINCE }];
    const { http } = gitee({ 'GET /user': () => fixture('user'), 'GET /repos/acme/widgets/issues': () => page });
    const result = await writeTool('gitee_create_issue').reconcile(CREATE_ARGS, { http, repo: REPO, marker: MARKER, since: SINCE });
    expect(result).toBe('absent');
  });

  it('reconciles a created issue as unknown when three full pages are all newer than the send', async () => {
    const { http, seen } = gitee({
      'GET /user': () => fixture('user'),
      'GET /repos/acme/widgets/issues': request => createdIssues(PAGE, (Number(request.url.searchParams.get('page')) - 1) * PAGE),
    });
    const result = await writeTool('gitee_create_issue').reconcile(CREATE_ARGS, { http, repo: REPO, marker: MARKER, since: SINCE });
    expect(result).toBeUndefined();
    expect(seen.filter(request => request.url.pathname.endsWith('/issues'))).toHaveLength(3);
  });

  it('reconciles a comment found among the comments since the send, newest first', async () => {
    const mine = { ...createdComments(1)[0], id: 9100, body: `收到\n\n${markerComment(MARKER)}` };
    const { http, seen } = gitee({ 'GET /repos/acme/widgets/issues/I8ABC/comments': () => [mine, ...createdComments(2, 1)] });
    const receipt = await writeTool('gitee_comment_issue').reconcile(COMMENT_ARGS, { http, repo: REPO, marker: MARKER, since: SINCE });
    expect(receipt).toEqual({ id: '9100', url: 'https://gitee.com/acme/widgets/issues/I8ABC#note_9100' });
    expect(Object.fromEntries(seen[0].url.searchParams)).toMatchObject({
      since: '2026-10-19T23:55:00.000Z',
      order: 'desc',
      per_page: String(PAGE),
      page: '1',
    });
  });

  it('reconciles a comment as absent when the listing ended or reached back before the send', async () => {
    const short = gitee({ 'GET /repos/acme/widgets/issues/I8ABC/comments': () => createdComments(2) });
    const context = { repo: REPO, marker: MARKER, since: SINCE };
    expect(await writeTool('gitee_comment_issue').reconcile(COMMENT_ARGS, { ...context, http: short.http })).toBe('absent');
    const page = [...createdComments(PAGE - 1), { ...fixture('comment'), created_at: BEFORE_SINCE }];
    const reaching = gitee({ 'GET /repos/acme/widgets/issues/I8ABC/comments': () => page });
    expect(await writeTool('gitee_comment_issue').reconcile(COMMENT_ARGS, { ...context, http: reaching.http })).toBe('absent');
  });

  it('reconciles a comment as unknown when three full pages are all newer than the send', async () => {
    const { http, seen } = gitee({
      'GET /repos/acme/widgets/issues/I8ABC/comments': request =>
        createdComments(PAGE, (Number(request.url.searchParams.get('page')) - 1) * PAGE),
    });
    const result = await writeTool('gitee_comment_issue').reconcile(COMMENT_ARGS, { http, repo: REPO, marker: MARKER, since: SINCE });
    expect(result).toBeUndefined();
    expect(seen).toHaveLength(3);
  });

  it('lets a failed reconcile read propagate instead of reporting not created', async () => {
    const { http } = gitee({ 'GET /user': () => fixture('user'), 'GET /repos/acme/widgets/issues': { status: 503 } });
    const context = { http, repo: REPO, marker: MARKER, since: SINCE };
    const error = await failure(writeTool('gitee_create_issue').reconcile(CREATE_ARGS, context));
    expect(error.kind).toBe('unavailable');
  });

  it('surfaces a 401 as needs_reauth', async () => {
    const { http } = gitee({ 'GET /user': { status: 401 } });
    expect((await failure(giteePlugin.verify(http))).kind).toBe('needs_reauth');
  });
});
