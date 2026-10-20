import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ConnectorError, markerComment, type ConnectorWriteHttp } from '../src/connectors/framework/contract.js';
import { createConnectorHttp, type ConnectorFetch } from '../src/connectors/framework/http.js';
import { githubPlugin } from '../src/connectors/plugins/github/index.js';

const REPO = 'acme/widgets';
const MARKER = 'dailybot:action-42';
const SINCE = '2026-10-20T00:00:00Z';

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/connector-github/${name}.json`, import.meta.url), 'utf8'));
}

type Call = { method: string; path: string; query: URLSearchParams; body: unknown };
type Reply = { status?: number; body: unknown };

/** Exercises the real framework client: routes answer by method and path, everything else is a 404. */
function github(routes: Record<string, Reply | ((call: Call) => Reply)>): { http: ConnectorWriteHttp; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: ConnectorFetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const call = { method, path: url.pathname, query: url.searchParams, body };
    calls.push(call);
    const route = routes[`${method} ${url.pathname}`];
    const reply = typeof route === 'function' ? route(call) : route ?? { status: 404, body: { message: 'Not Found' } };
    return new Response(JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { http: createConnectorHttp(githubPlugin.manifest, 'test-token', fetcher), calls };
}

function readTool(name: string) {
  const tool = githubPlugin.readTools.find(candidate => candidate.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool;
}

function writeTool(name: string) {
  const tool = githubPlugin.writeTools.find(candidate => candidate.name === name);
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

function comment(id: number, body: string) {
  return {
    id,
    body,
    user: { login: 'alice' },
    created_at: '2026-10-19T09:00:00Z',
    html_url: `https://github.com/acme/widgets/issues/12#issuecomment-${id}`,
  };
}

describe('github plugin manifest', () => {
  it('declares the GitHub api, a bearer token field and repository resources', () => {
    const { manifest } = githubPlugin;
    expect(manifest.id).toBe('github');
    expect(manifest.apiBase).toBe('https://api.github.com');
    expect(manifest.auth.placement).toEqual({ kind: 'header', name: 'Authorization', prefix: 'Bearer ' });
    expect(manifest.auth.fields).toEqual([
      { key: 'token', label: '个人访问令牌', placeholder: 'github_pat_…', sensitive: true, required: true },
    ]);
    expect(manifest.auth.scopesHint).toContain('Issues');
    expect(manifest.resource).toEqual({ kind: 'repository', label: '仓库' });
  });

  it('gives every tool a repo parameter', () => {
    const names = [...githubPlugin.readTools, ...githubPlugin.writeTools].map(tool => tool.name);
    expect(names).toEqual(['github_list_issues', 'github_get_issue', 'github_list_pulls', 'github_list_commits',
      'github_create_issue', 'github_comment_issue']);
    for (const tool of [...githubPlugin.readTools, ...githubPlugin.writeTools]) {
      expect(JSON.stringify(tool.parameters), tool.name).toContain('"repo"');
    }
  });
});

describe('github plugin account and repositories', () => {
  it('verifies the token by reading the signed-in user', async () => {
    const { http, calls } = github({ 'GET /user': { body: fixture('user') } });
    expect(await githubPlugin.verify(http)).toEqual({
      login: 'acme-bot',
      name: 'Acme Bot',
      avatarUrl: 'https://avatars.example.test/u/1001',
    });
    expect(calls.map(call => call.path)).toEqual(['/user']);
  });

  it('lists repositories page by page and reports whether another page exists', async () => {
    const repos = Array.from({ length: 50 }, (_, index) => ({
      full_name: `acme/repo-${index}`,
      private: index % 2 === 0,
      html_url: `https://github.com/acme/repo-${index}`,
    }));
    const { http, calls } = github({
      'GET /user/repos': call => ({ body: call.query.get('page') === '1' ? repos : repos.slice(0, 3) }),
    });
    const first = await githubPlugin.listResources(http, 1);
    expect(first.hasMore).toBe(true);
    expect(first.items[0]).toEqual({
      id: 'acme/repo-0',
      name: 'acme/repo-0',
      private: true,
      url: 'https://github.com/acme/repo-0',
    });
    const second = await githubPlugin.listResources(http, 2);
    expect(second).toMatchObject({ hasMore: false });
    expect(second.items).toHaveLength(3);
    expect(Object.fromEntries(calls[0].query)).toEqual({
      per_page: '50',
      page: '1',
      sort: 'updated',
      affiliation: 'owner,collaborator,organization_member',
    });
  });

  it('surfaces a rejected token as needs_reauth', async () => {
    const { http } = github({ 'GET /user': { status: 401, body: { message: 'Bad credentials' } } });
    const error = await failure(githubPlugin.verify(http));
    expect(error.kind).toBe('needs_reauth');
  });
});

describe('github plugin read tools', () => {
  it('lists issues without the pull requests the issues api mixes in', async () => {
    const { http, calls } = github({ 'GET /repos/acme/widgets/issues': { body: fixture('issues') } });
    const result = await readTool('github_list_issues').execute({ repo: REPO }, { http, repo: REPO });
    expect(result.items).toEqual([
      {
        number: 12,
        title: 'Widget spins backwards',
        state: 'open',
        author: 'alice',
        assignees: ['bob'],
        labels: ['bug', 'p1'],
        comments: 3,
        updatedAt: '2026-10-19T08:00:00Z',
        url: 'https://github.com/acme/widgets/issues/12',
      },
      expect.objectContaining({ number: 10, labels: ['enhancement'] }),
      expect.objectContaining({ number: 9, assignees: ['alice', 'carol'] }),
    ]);
    expect(result.urls).toEqual([
      'https://github.com/acme/widgets/issues/12',
      'https://github.com/acme/widgets/issues/10',
      'https://github.com/acme/widgets/issues/9',
    ]);
    expect(result.truncated).toBe(false);
    expect(calls[0].query.get('state')).toBe('open');
  });

  it('respects the issue limit and marks the list as truncated', async () => {
    const { http, calls } = github({ 'GET /repos/acme/widgets/issues': { body: fixture('issues') } });
    const args = { repo: REPO, state: 'all', since: '2026-10-01T00:00:00Z', limit: 2 };
    const result = await readTool('github_list_issues').execute(args, { http, repo: REPO });
    expect(result.items.map(item => (item as { number: number }).number)).toEqual([12, 10]);
    expect(result.truncated).toBe(true);
    expect(calls[0].query.get('state')).toBe('all');
    expect(calls[0].query.get('since')).toBe('2026-10-01T00:00:00Z');
  });

  it('reads one issue, clips its long body and keeps only the most recent comments', async () => {
    const issue = { ...(fixture('issues') as object[])[0], body: 'x'.repeat(5000), comments: 3 };
    const comments = [comment(1, 'first'), comment(2, 'y'.repeat(4500)), comment(3, 'third')];
    const { http, calls } = github({
      'GET /repos/acme/widgets/issues/12': { body: issue },
      'GET /repos/acme/widgets/issues/12/comments': call => {
        const page = Number(call.query.get('page'));
        const size = Number(call.query.get('per_page'));
        return { body: comments.slice((page - 1) * size, page * size) };
      },
    });
    const result = await readTool('github_get_issue').execute({ repo: REPO, number: 12, comments: 2 }, { http, repo: REPO });
    expect(result.truncated).toBe(true);
    const [item] = result.items as { body: string; comments: { id: string; author: string; body: string }[] }[];
    expect(item.body).toHaveLength(4001);
    expect(item.body.endsWith('…')).toBe(true);
    expect(item.comments.map(entry => entry.id)).toEqual(['2', '3']);
    expect(item.comments[0].body).toHaveLength(4001);
    expect(item.comments[1]).toMatchObject({ author: 'alice', body: 'third', createdAt: '2026-10-19T09:00:00Z' });
    expect(result.urls[0]).toBe('https://github.com/acme/widgets/issues/12');
    expect(calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('reads an issue without comments in a single request', async () => {
    const issue = { ...(fixture('issues') as object[])[3], comments: 0 };
    const { http, calls } = github({ 'GET /repos/acme/widgets/issues/9': { body: issue } });
    const result = await readTool('github_get_issue').execute({ repo: REPO, number: 9 }, { http, repo: REPO });
    expect(result.truncated).toBe(false);
    expect(result.items[0]).toMatchObject({ number: 9, body: '', comments: [] });
    expect(calls).toHaveLength(1);
  });

  it('lists pull requests with their branches and merge state', async () => {
    const { http, calls } = github({ 'GET /repos/acme/widgets/pulls': { body: fixture('pulls') } });
    const result = await readTool('github_list_pulls').execute({ repo: REPO, state: 'all' }, { http, repo: REPO });
    expect(result.items).toEqual([
      {
        number: 11,
        title: 'Fix the spin direction',
        state: 'open',
        draft: false,
        merged: false,
        author: 'bob',
        head: 'fix/spin',
        base: 'main',
        updatedAt: '2026-10-18T08:00:00Z',
        url: 'https://github.com/acme/widgets/pull/11',
      },
      expect.objectContaining({ number: 8, state: 'closed', merged: true }),
    ]);
    expect(result.truncated).toBe(false);
    expect(calls[0].query.get('state')).toBe('all');
  });

  it('lists commits with a short sha and only the first message line', async () => {
    const { http } = github({ 'GET /repos/acme/widgets/commits': { body: fixture('commits') } });
    const result = await readTool('github_list_commits').execute({ repo: REPO, limit: 1 }, { http, repo: REPO });
    expect(result.items).toEqual([
      {
        sha: 'a1b2c3d',
        message: 'fix: reverse the spin',
        author: 'bob',
        date: '2026-10-18T07:00:00Z',
        url: 'https://github.com/acme/widgets/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      },
    ]);
    expect(result.truncated).toBe(true);
  });

  it('falls back to the git author name when the commit has no GitHub user', async () => {
    const { http } = github({ 'GET /repos/acme/widgets/commits': { body: fixture('commits') } });
    const result = await readTool('github_list_commits').execute({ repo: REPO }, { http, repo: REPO });
    expect(result.items[1]).toMatchObject({ sha: '0f1e2d3', author: 'Carol Example' });
    expect(result.truncated).toBe(false);
  });

  it('rejects a malformed repo before making any request', async () => {
    const { http, calls } = github({});
    for (const repo of ['widgets', 'acme/widgets/extra', '../acme', 'acme/wid gets', 'acme/']) {
      const error = await failure(readTool('github_list_issues').execute({ repo }, { http, repo }));
      expect(error.kind, repo).toBe('invalid');
      expect(error.message).toBe('仓库格式应为 owner/name');
    }
    expect(calls).toEqual([]);
  });
});

describe('github plugin write tools', () => {
  it('previews a new issue and a comment without any request', () => {
    const create = writeTool('github_create_issue');
    expect(create.preview({ repo: REPO, title: 'Broken', body: 'Steps to reproduce' })).toEqual({
      target: 'acme/widgets',
      title: 'Broken',
      body: 'Steps to reproduce',
    });
    const preview = writeTool('github_comment_issue').preview({ repo: REPO, number: 12, body: 'Fixed in #11' });
    expect(preview).toMatchObject({ target: 'acme/widgets #12', body: 'Fixed in #11' });
  });

  it('lists the labels in the preview details so the card shows everything that will be sent', () => {
    const args = { repo: REPO, title: 'Broken', body: 'Steps', labels: ['bug', 'p1'] };
    expect(writeTool('github_create_issue').preview(args).details).toEqual(['标签：bug、p1']);
  });

  it('creates an issue with the marker appended exactly once and returns the receipt', async () => {
    const { http, calls } = github({
      'POST /repos/acme/widgets/issues': { status: 201, body: { number: 13, html_url: 'https://github.com/acme/widgets/issues/13' } },
    });
    const args = { repo: REPO, title: 'Broken', body: 'Steps', labels: ['bug'] };
    const receipt = await writeTool('github_create_issue').send(args, { http, repo: REPO, marker: MARKER });
    expect(receipt).toEqual({ id: '13', url: 'https://github.com/acme/widgets/issues/13' });
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({ title: 'Broken', body: `Steps\n\n${markerComment(MARKER)}`, labels: ['bug'] });
  });

  it('comments on an issue with the marker appended exactly once', async () => {
    const { http, calls } = github({
      'POST /repos/acme/widgets/issues/12/comments': { status: 201, body: comment(501, 'ignored') },
    });
    const args = { repo: REPO, number: 12, body: 'Fixed in #11' };
    const receipt = await writeTool('github_comment_issue').send(args, { http, repo: REPO, marker: MARKER });
    expect(receipt).toEqual({ id: '501', url: 'https://github.com/acme/widgets/issues/12#issuecomment-501' });
    expect(calls[0].body).toEqual({ body: `Fixed in #11\n\n${markerComment(MARKER)}` });
  });
});

describe('github plugin reconcile', () => {
  const issueArgs = { repo: REPO, title: 'Broken', body: 'Steps' };
  const commentArgs = { repo: REPO, number: 12, body: 'Fixed' };
  const context = { repo: REPO, marker: MARKER, since: SINCE };
  const marked = `Steps\n\n${markerComment(MARKER)}`;

  function issue(number: number, createdAt: string, body = 'other') {
    return { number, body, created_at: createdAt, html_url: `https://github.com/acme/widgets/issues/${number}` };
  }

  /** `count` issues created after SINCE, newest first, one minute apart. */
  function newerIssues(count: number, offset = 0) {
    return Array.from({ length: count }, (_, index) => {
      const minute = 600 - offset - index;
      return issue(1000 - offset - index, new Date(Date.parse(SINCE) + minute * 60_000).toISOString());
    });
  }

  it('finds a created issue among the token owner\'s issues created most recently', async () => {
    const { http, calls } = github({
      'GET /user': { body: fixture('user') },
      'GET /repos/acme/widgets/issues': {
        body: [issue(14, '2026-10-20T00:05:00Z'), issue(13, '2026-10-20T00:01:00Z', marked)],
      },
    });
    const receipt = await writeTool('github_create_issue').reconcile(issueArgs, { http, ...context });
    expect(receipt).toEqual({ id: '13', url: 'https://github.com/acme/widgets/issues/13' });
    const listing = calls.find(call => call.path === '/repos/acme/widgets/issues');
    expect(Object.fromEntries(listing?.query ?? [])).toEqual({
      state: 'all',
      creator: 'acme-bot',
      sort: 'created',
      direction: 'desc',
      per_page: '100',
      page: '1',
    });
  });

  it('reports an issue as absent when the listing ended before reaching the send time', async () => {
    const { http } = github({
      'GET /user': { body: fixture('user') },
      'GET /repos/acme/widgets/issues': { body: [issue(14, '2026-10-20T00:05:00Z')] },
    });
    expect(await writeTool('github_create_issue').reconcile(issueArgs, { http, ...context })).toBe('absent');
  });

  it('reports an issue as absent when a full page already reaches back past the send time', async () => {
    const page = [...newerIssues(99), issue(1, '2026-10-19T23:00:00Z')];
    const { http, calls } = github({
      'GET /user': { body: fixture('user') },
      'GET /repos/acme/widgets/issues': { body: page },
    });
    expect(await writeTool('github_create_issue').reconcile(issueArgs, { http, ...context })).toBe('absent');
    expect(calls.filter(call => call.path === '/repos/acme/widgets/issues')).toHaveLength(1);
  });

  it('leaves an issue undetermined when three full pages are all newer than the send time', async () => {
    const { http, calls } = github({
      'GET /user': { body: fixture('user') },
      'GET /repos/acme/widgets/issues': call => ({ body: newerIssues(100, (Number(call.query.get('page')) - 1) * 100) }),
    });
    expect(await writeTool('github_create_issue').reconcile(issueArgs, { http, ...context })).toBeUndefined();
    const pages = calls.filter(call => call.path === '/repos/acme/widgets/issues').map(call => call.query.get('page'));
    expect(pages).toEqual(['1', '2', '3']);
  });

  it('finds a comment updated since the send time', async () => {
    const { http, calls } = github({
      'GET /repos/acme/widgets/issues/12/comments': { body: [comment(90, 'other'), comment(91, `Fixed\n\n${markerComment(MARKER)}`)] },
    });
    const receipt = await writeTool('github_comment_issue').reconcile(commentArgs, { http, ...context });
    expect(receipt).toEqual({ id: '91', url: 'https://github.com/acme/widgets/issues/12#issuecomment-91' });
    expect(calls[0].query.get('per_page')).toBe('100');
    expect(Date.parse(calls[0].query.get('since') ?? '')).toBeLessThanOrEqual(Date.parse(SINCE));
  });

  it('reports a comment as absent when the filtered listing came back short', async () => {
    const { http } = github({ 'GET /repos/acme/widgets/issues/12/comments': { body: [comment(1, 'unrelated')] } });
    expect(await writeTool('github_comment_issue').reconcile(commentArgs, { http, ...context })).toBe('absent');
  });

  it('leaves a comment undetermined when three full pages came back without the marker', async () => {
    const full = Array.from({ length: 100 }, (_, index) => comment(index + 1, 'busy thread'));
    const { http, calls } = github({ 'GET /repos/acme/widgets/issues/12/comments': { body: full } });
    expect(await writeTool('github_comment_issue').reconcile(commentArgs, { http, ...context })).toBeUndefined();
    expect(calls.map(call => call.query.get('page'))).toEqual(['1', '2', '3']);
  });

  it('lets a failed read during reconcile propagate instead of claiming nothing was sent', async () => {
    const { http } = github({ 'GET /user': { status: 403, body: {} } });
    const error = await failure(writeTool('github_create_issue').reconcile(issueArgs, { http, ...context }));
    expect(error.kind).toBe('forbidden');
  });
});
