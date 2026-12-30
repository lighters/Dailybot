import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Credential } from '@earendil-works/pi-ai';
import { SearchChain } from '../src/connectors/search-chain.js';
import { WebSearchService, type SearchFetch } from '../src/connectors/web-search.js';

const KEY = 'k-mm-secret';

const EXA_TEXT = [
  'Title: MiniMax M3 release\nURL: https://www.minimax.io/blog/minimax-m3\nPublished: 2026-05-31T17:31:18.000Z\n' +
    'Author: MiniMax\nHighlights:\nMiniMax M3 is officially released today.',
  'Title: Models - MiniMax API Docs\nURL: https://platform.minimax.io/docs/models\nHighlights:\nModel list.',
].join('\n\n---\n\n');

type Call = { url: string; init?: RequestInit };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function exaSse(text: string): Response {
  const payload = JSON.stringify({ result: { content: [{ type: 'text', text }] }, jsonrpc: '2.0', id: 1 });
  return new Response(`event: message\ndata: ${payload}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
}

const ROUTES: Record<string, () => Response> = {
  'api.tavily.com': () => json({ results: [{ title: 'Tavily hit', url: 'https://t.example/a', content: 'from tavily' }] }),
  'api.minimaxi.com': () =>
    json({
      organic: [{ title: 'MiniMax hit', link: 'https://m.example/a', snippet: 'from minimax', date: '2026-10-19' }],
      base_resp: { status_code: 0, status_msg: 'success' },
    }),
  'api.minimax.io': () =>
    json({ organic: [{ title: 'Global hit', link: 'https://g.example/a', snippet: 'global' }], base_resp: { status_code: 0 } }),
  'open.bigmodel.cn': () =>
    json({ search_result: [{ title: 'Zhipu hit', link: 'https://z.example/a', content: 'from zhipu', publish_date: '2026-10-18' }] }),
  'mcp.exa.ai': () => exaSse(EXA_TEXT),
};

describe('SearchChain', () => {
  let dir: string;
  let calls: Call[];
  let overrides: Record<string, () => Response | Promise<Response>>;
  let creds: Record<string, Credential>;
  let clock: number;

  const fetcher: SearchFetch = async (url, init) => {
    calls.push({ url, init });
    const host = new URL(url).hostname;
    const route = overrides[host] ?? ROUTES[host];
    if (!route) throw new TypeError('fetch failed');
    return route();
  };

  function chain(user = new WebSearchService(join(dir, 'search-credentials.json'), fetcher)) {
    return new SearchChain({
      user,
      credentials: { read: async (provider: string) => creds[provider] },
      fetch: fetcher,
      now: () => clock,
    });
  }

  function hosts(): string[] {
    return calls.map(c => new URL(c.url).hostname);
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dailybot-search-chain-'));
    calls = [];
    overrides = {};
    creds = {};
    clock = 1_000_000;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("uses the user's key first", async () => {
    const user = new WebSearchService(join(dir, 'search-credentials.json'), fetcher);
    await user.connect('tavily', 'tv-key');
    creds['minimax-cn'] = { type: 'api_key', key: KEY };
    calls = [];
    const searcher = chain(user);
    expect(await searcher.active()).toEqual({ provider: 'user', name: 'Tavily（你填写的密钥）' });
    const hits = await searcher.search('MiniMax M3.1 Flash', { limit: 5 });
    expect(hits[0].title).toBe('Tavily hit');
    expect(hosts()).toEqual(['api.tavily.com']);
  });

  it("falls through when the user's key fails and records the failure", async () => {
    const user = new WebSearchService(join(dir, 'search-credentials.json'), fetcher);
    await user.connect('tavily', 'tv-key');
    overrides['api.tavily.com'] = () => json({}, 401);
    creds['minimax-cn'] = { type: 'api_key', key: KEY };
    const searcher = chain(user);
    const hits = await searcher.search('q', { limit: 5 });
    expect(hits[0].title).toBe('MiniMax hit');
    expect(searcher.lastOutcome()).toMatchObject({ state: 'ok', provider: 'minimax' });
    expect((await searcher.active()).provider).toBe('minimax');
  });

  it("forgets the old key's failure and cooldown when the key is replaced or removed", async () => {
    const user = new WebSearchService(join(dir, 'search-credentials.json'), fetcher);
    await user.connect('tavily', 'tv-key');
    overrides['api.tavily.com'] = () => json({}, 401);
    const searcher = chain(user);
    await searcher.search('q', { limit: 5 });
    expect(searcher.failing()).toEqual(['user']);

    delete overrides['api.tavily.com'];
    await user.connect('tavily', 'tv-key-2');
    expect(searcher.failing()).toEqual([]);
    expect(searcher.lastOutcome()).toBeUndefined();
    calls = [];
    expect((await searcher.search('q', { limit: 5 }))[0].title).toBe('Tavily hit');
    expect(hosts()).toEqual(['api.tavily.com']);

    overrides['api.tavily.com'] = () => json({}, 401);
    await searcher.search('q', { limit: 5 });
    await user.disconnect();
    expect(searcher.failing()).toEqual([]);
    expect(searcher.lastOutcome()).toBeUndefined();
  });

  it("an old key's failure that lands after a reconnect does not cool down the new key", async () => {
    const user = new WebSearchService(join(dir, 'search-credentials.json'), fetcher);
    await user.connect('tavily', 'tv-key');
    let failOld!: () => void;
    overrides['api.tavily.com'] = () => new Promise(resolve => {
      failOld = () => resolve(json({}, 401));
    });
    const searcher = chain(user);
    const inFlight = searcher.search('q', { limit: 5 });
    await vi.waitFor(() => expect(failOld).toBeDefined());
    const release = failOld;
    delete overrides['api.tavily.com'];
    await user.connect('tavily', 'tv-key-2');
    expect(searcher.failing()).toEqual([]);
    release();
    await inFlight;
    expect(searcher.failing()).toEqual([]);
    expect(searcher.lastOutcome()).toMatchObject({ state: 'ok', provider: 'exa' });
  });

  it('retains the new cooldown and per-request provider when an old key succeeds late', async () => {
    const user = new WebSearchService(join(dir, 'search-credentials.json'), fetcher);
    await user.connect('tavily', 'first-fixture');
    let finish!: () => void;
    overrides['api.tavily.com'] = () => new Promise(resolve => {
      finish = () => resolve(ROUTES['api.tavily.com']());
    });
    const searcher = chain(user);
    const source = vi.fn();
    const pending = searcher.search('first', { limit: 5, onProvider: source });
    await vi.waitFor(() => expect(finish).toBeDefined());
    delete overrides['api.tavily.com'];
    await user.connect('tavily', 'second-fixture');
    overrides['api.tavily.com'] = () => json({}, 401);
    await searcher.search('second', { limit: 5 });
    expect(searcher.failing()).toContain('user');
    finish();
    expect((await pending)[0].title).toBe('Tavily hit');
    expect(source).toHaveBeenCalledWith('tavily');
    expect(searcher.failing()).toContain('user');
    expect(searcher.lastOutcome()).toMatchObject({ state: 'ok', provider: 'exa' });
  });

  it("when everything fails, the user's key problem is the error so the user knows what to fix", async () => {
    const user = new WebSearchService(join(dir, 'search-credentials.json'), fetcher);
    await user.connect('tavily', 'tv-key');
    overrides['api.tavily.com'] = () => json({}, 401);
    overrides['mcp.exa.ai'] = () => json({}, 503);
    await expect(chain(user).search('q', { limit: 5 })).rejects.toThrow(
      '搜索服务拒绝了这个密钥（密钥无效或已过期）。请在设置 → 连接 → 联网搜索里更换密钥'
    );
  });

  it('uses minimax-cn with the connected key', async () => {
    creds['minimax-cn'] = { type: 'api_key', key: KEY };
    const hits = await chain().search('DeepSeek V4.1 Flash', { limit: 5 });
    expect(calls[0].url).toBe('https://api.minimaxi.com/v1/coding_plan/search');
    const headers = new Headers(calls[0].init?.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ q: 'DeepSeek V4.1 Flash' });
    expect(hits).toEqual([{ title: 'MiniMax hit', url: 'https://m.example/a', snippet: 'from minimax' }]);
  });

  it('minimax business error is a failure', async () => {
    creds['minimax-cn'] = { type: 'api_key', key: KEY };
    overrides['api.minimaxi.com'] = () => json({ organic: [], base_resp: { status_code: 1004, status_msg: 'bad key' } });
    const hits = await chain().search('q', { limit: 5 });
    expect(hosts()).toEqual(['api.minimaxi.com', 'mcp.exa.ai']);
    expect(hits[0].url).toBe('https://www.minimax.io/blog/minimax-m3');
  });

  it('uses an OAuth access token and skips empty credentials', async () => {
    creds['minimax-cn'] = { type: 'api_key' };
    creds.minimax = { type: 'oauth', access: 'oauth-access', refresh: 'r', expires: 0 };
    const hits = await chain().search('q', { limit: 5 });
    expect(hosts()).toEqual(['api.minimax.io']);
    expect(new Headers(calls[0].init?.headers).get('authorization')).toBe('Bearer oauth-access');
    expect(hits[0].title).toBe('Global hit');
  });

  it('uses zhipu when only GLM is connected', async () => {
    creds['zai-coding-cn'] = { type: 'api_key', key: 'zp-key' };
    const query = '对比'.repeat(50);
    const hits = await chain().search(query, { limit: 4 });
    expect(calls[0].url).toBe('https://open.bigmodel.cn/api/paas/v4/web_search');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      search_query: query.slice(0, 70),
      search_engine: 'search_std',
      search_intent: false,
      count: 4,
    });
    expect(hits[0]).toEqual({ title: 'Zhipu hit', url: 'https://z.example/a', snippet: 'from zhipu' });
  });

  it('uses exa without any credential and parses its SSE answer', async () => {
    const hits = await chain().search('MiniMax M3', { limit: 5 });
    expect(calls[0].url).toBe('https://mcp.exa.ai/mcp');
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body.method).toBe('tools/call');
    expect(body.params).toEqual({ name: 'web_search_exa', arguments: { query: 'MiniMax M3', numResults: 5 } });
    expect(hits).toEqual([
      { title: 'MiniMax M3 release', url: 'https://www.minimax.io/blog/minimax-m3', snippet: 'MiniMax M3 is officially released today.' },
      { title: 'Models - MiniMax API Docs', url: 'https://platform.minimax.io/docs/models', snippet: 'Model list.' },
    ]);
  });

  it('fails over in order and skips a provider during its cooldown', async () => {
    creds['minimax-cn'] = { type: 'api_key', key: KEY };
    overrides['api.minimaxi.com'] = () => json({}, 500);
    const searcher = chain();
    await searcher.search('q', { limit: 5 });
    await searcher.search('q', { limit: 5 });
    expect(hosts()).toEqual(['api.minimaxi.com', 'mcp.exa.ai', 'mcp.exa.ai']);

    clock += 600_001;
    calls = [];
    await searcher.search('q', { limit: 5 });
    expect(hosts()).toEqual(['api.minimaxi.com', 'mcp.exa.ai']);
  });

  it.each(['http', 'mcp'] as const)('distinguishes an Exa %s rate limit through cooldown and recovery', async mode => {
    const result = { _meta: { 'ai.exa/rateLimited': true }, isError: true, content: [{ type: 'text', text: KEY }] };
    overrides['mcp.exa.ai'] = () => mode === 'http'
      ? json({ error: KEY }, 429)
      : new Response(`event: message\ndata: ${JSON.stringify({ result })}\n\n`);
    const searcher = chain();
    for (const query of ['first', 'again']) {
      await expect(searcher.search(query, { limit: 5 })).rejects.toMatchObject({
        statusCode: 429,
        message: 'Exa 公共搜索已限流，请稍后再试。也可以在设置 → 联网搜索里连接其他搜索服务。',
      });
    }
    expect(calls).toHaveLength(1);
    expect(searcher.lastOutcome()).toMatchObject({ state: 'failed', provider: 'exa', reason: 'rate_limit' });
    expect(JSON.stringify(searcher.lastOutcome())).not.toContain(KEY);
    clock += 600_001;
    delete overrides['mcp.exa.ai'];
    expect(await searcher.search('retry', { limit: 5 })).toHaveLength(2);
    expect(searcher.lastOutcome()).not.toHaveProperty('reason');
    overrides['mcp.exa.ai'] = () => json({}, 503);
    await expect(searcher.search('unavailable', { limit: 5 })).rejects.toMatchObject({ statusCode: 502 });
  });

  it('with only Exa and Exa unreachable, the error says what to connect', async () => {
    overrides['mcp.exa.ai'] = () => {
      throw new TypeError('fetch failed');
    };
    const searcher = chain();
    await expect(searcher.search('q', { limit: 5 })).rejects.toThrow(
      '现在无法联网搜索：没有连接 MiniMax 或智谱模型账号，Exa 公共搜索也连不上。'
    );
    expect(searcher.lastOutcome()).toMatchObject({ state: 'failed', provider: 'exa' });
    expect(searcher.failing()).toEqual(['exa']);
  });

  it('with a model account configured, all failing says to try again later', async () => {
    creds['minimax-cn'] = { type: 'api_key', key: KEY };
    overrides['api.minimaxi.com'] = () => json({}, 500);
    overrides['mcp.exa.ai'] = () => json({}, 503);
    const searcher = chain();
    await expect(searcher.search('q', { limit: 5 })).rejects.toThrow('搜索服务暂时都不可用，请稍后再试。');
    expect(searcher.failing()).toEqual(['minimax', 'exa']);
  });

  it('drops links longer than 2000 characters', async () => {
    creds['minimax-cn'] = { type: 'api_key', key: KEY };
    overrides['api.minimaxi.com'] = () =>
      json({
        organic: [
          { title: 'long', link: `https://m.example/${'a'.repeat(2001)}`, snippet: 's' },
          { title: 'ok', link: 'https://m.example/ok', snippet: 's' },
        ],
        base_resp: { status_code: 0 },
      });
    const hits = await chain().search('q', { limit: 5 });
    expect(hits.map(h => h.title)).toEqual(['ok']);
  });

  it('errors never contain the key', async () => {
    creds['minimax-cn'] = { type: 'api_key', key: KEY };
    overrides['api.minimaxi.com'] = () => json({ base_resp: { status_code: 1004, status_msg: `invalid ${KEY}` } });
    overrides['mcp.exa.ai'] = () => json({}, 503);
    const searcher = chain();
    const error = await searcher.search('q', { limit: 5 }).catch((err: unknown) => err);
    expect(String(error instanceof Error ? error.message : error)).not.toContain(KEY);
    expect(JSON.stringify(searcher.lastOutcome())).not.toContain(KEY);
  });

  it('an unreadable credential store counts as no model account', async () => {
    const searcher = new SearchChain({
      user: new WebSearchService(join(dir, 'search-credentials.json'), fetcher),
      credentials: {
        read: async () => {
          throw new Error('模型授权存储无法读取');
        },
      },
      fetch: fetcher,
      now: () => clock,
    });
    expect((await searcher.active()).provider).toBe('exa');
    expect((await searcher.search('q', { limit: 5 }))[0].url).toBe('https://www.minimax.io/blog/minimax-m3');
  });

  it('active() reports the first usable provider and its name', async () => {
    expect(await chain().active()).toEqual({ provider: 'exa', name: 'Exa 公共搜索（免费，境外服务，需要能访问外网）' });
    creds['zai'] = { type: 'api_key', key: 'z' };
    expect(await chain().active()).toEqual({ provider: 'zhipu', name: '智谱（已连接的模型账号）' });
    creds['minimax-cn'] = { type: 'api_key', key: KEY };
    expect(await chain().active()).toEqual({ provider: 'minimax', name: 'MiniMax（已连接的模型账号）' });
  });
});
