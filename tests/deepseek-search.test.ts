import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { WebCapability, todaySearches, updateSearchBudget, type WebEvidence } from '../src/capabilities/web.js';
import { fetchPublicPage, type FetchPageOptions, type PublicPage } from '../src/connectors/web-fetch.js';
import { SearchChain } from '../src/connectors/search-chain.js';
import { WebSearchService, SEARCH_CREDENTIALS_FILE, type SearchFetch } from '../src/connectors/web-search.js';

// DeepSeek's Search and Fetch API takes the same key as its model API; the user pastes it under 联网搜索.
const KEY = 'sk-deepseek-test-1';
const SEARCH_URL = 'https://api.deepseek.com/v1/tools/search';
const FETCH_URL = 'https://api.deepseek.com/v1/tools/fetch';

let dir: string;
let app: Application | undefined;
let requests: { url: string; headers: Headers; body: string }[];
let reply: (url: string, body: string) => Response;

const fetcher: SearchFetch = async (input, init) => {
  const body = String(init?.body ?? '');
  requests.push({ url: input, headers: new Headers(init?.headers), body });
  return reply(input, body);
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const searchAnswer = {
  results: [
    {
      rerank_score: 2.4,
      title: 'DeepSeek <b>V4.1</b> 发布',
      url: 'https://api-docs.deepseek.com/news/news261017',
      snippet: '短摘要',
      summary: '给模型读的长摘要',
      content: '',
      site_name: null,
      date: '2026-10-17T00:00:00+00:00',
      authority: 3,
    },
    { title: '不是网页', url: 'ftp://example.org/x', snippet: 'x', summary: 'x' },
    { title: '只有短摘要', url: 'https://example.org/short', snippet: '短摘要二', summary: '' },
  ],
};

const page = (overrides: Partial<PublicPage> = {}): PublicPage => ({
  finalUrl: 'https://example.org/article',
  status: 200,
  contentType: 'text/html; charset=utf-8',
  title: '原页面',
  text: '正文'.repeat(200),
  truncated: false,
  ...overrides,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-deepseek-'));
  requests = [];
  reply = url => (url === SEARCH_URL ? json(searchAnswer) : json({ title: 'DeepSeek 读到的标题', content: '# 正文\n\n内容' }));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

test('DeepSeek search sends the key only in the header and turns its results into hits', async () => {
  const service = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher);
  await service.connect('deepseek', KEY);
  expect(service.id).toBe('deepseek');
  const hits = await service.search('长'.repeat(150), { limit: 5 });
  expect(hits).toEqual([
    { title: 'DeepSeek V4.1 发布', url: 'https://api-docs.deepseek.com/news/news261017', snippet: '给模型读的长摘要' },
    { title: '只有短摘要', url: 'https://example.org/short', snippet: '短摘要二' },
  ]);
  const sent = requests.at(-1)!;
  expect(sent.url).toBe(SEARCH_URL);
  expect(sent.headers.get('authorization')).toBe(`Bearer ${KEY}`);
  expect(sent.body).not.toContain(KEY);
  // DeepSeek accepts at most 128 characters; web_search allows 200.
  expect(JSON.parse(sent.body)).toEqual({ query: '长'.repeat(128), count: 5 });
});

test('a rejected DeepSeek key, an empty balance and a rate limit each read as what they are', async () => {
  reply = () => json({ error: { message: 'Authentication Fails', type: 'authentication_error', code: 'invalid' } }, 401);
  const service = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher);
  await expect(service.connect('deepseek', 'bad')).rejects.toThrow('密钥无效');
  expect(service.available()).toBe(false);

  reply = () => json(searchAnswer);
  await service.connect('deepseek', KEY);
  reply = () => json({ error: { message: 'Insufficient Balance', type: 'invalid_request_error', code: 'x' } }, 402);
  await expect(service.search('x', { limit: 1 })).rejects.toThrow('余额不足');
  expect(service.describe().problem).toContain('余额不足');

  // 429 is DeepSeek's per-second limit, not a used-up quota: a plain temporary failure, nothing to fix.
  reply = () => json({ error: { message: 'Rate limit', type: 'rate_limit', code: 'x' } }, 429);
  await expect(service.search('x', { limit: 1 })).rejects.toThrow('搜索服务暂时不可用');
});

test('the chain uses DeepSeek in the user-key position and names it', async () => {
  const service = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher);
  await service.connect('deepseek', KEY);
  const chain = new SearchChain({ user: service, credentials: { read: async () => undefined }, fetch: fetcher });
  expect(await chain.active()).toEqual({ provider: 'user', name: 'DeepSeek（你填写的密钥）' });
  const hits = await chain.search('DeepSeek', { limit: 1 });
  expect(hits).toHaveLength(1);
  expect(chain.lastOutcome()?.provider).toBe('user');
  expect(requests.at(-1)!.url).toBe(SEARCH_URL);
  // An empty balance is the user's to fix, so it wins over the generic message when Exa fails too.
  reply = () => json({ error: { message: 'Insufficient Balance', type: 'x', code: 'x' } }, 402);
  await expect(chain.search('DeepSeek', { limit: 1 })).rejects.toThrow('余额不足');
});

test('DeepSeek reads a page only with a DeepSeek key, and keeps a rejected key visible in settings', async () => {
  const service = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher);
  expect(service.canReadPages()).toBe(false);
  reply = url => (url === SEARCH_URL ? json({ results: [] }) : json({}));
  await service.connect('tavily', 'tvly-key');
  expect(service.canReadPages()).toBe(false);
  reply = url => (url === SEARCH_URL ? json(searchAnswer) : json({ title: '标题', content: '# 正文' }));
  await service.connect('deepseek', KEY);
  expect(service.canReadPages()).toBe(true);

  expect(await service.readPage('https://example.org/a')).toEqual({ title: '标题', text: '# 正文' });
  const sent = requests.at(-1)!;
  expect(sent.url).toBe(FETCH_URL);
  expect(JSON.parse(sent.body)).toEqual({ url: 'https://example.org/a' });
  expect(sent.headers.get('authorization')).toBe(`Bearer ${KEY}`);

  reply = () => json({ error: { message: 'no content', type: 'x', code: 'x' } }, 404);
  await expect(service.readPage('https://example.org/a')).rejects.toThrow('暂时不可用');
  expect(service.describe().problem).toBeUndefined();
  reply = () => json({ title: '', content: '' });
  await expect(service.readPage('https://example.org/a')).rejects.toThrow('暂时不可用');
  reply = () => json({ error: { message: 'bad key', type: 'x', code: 'x' } }, 401);
  await expect(service.readPage('https://example.org/a')).rejects.toThrow('更换密钥');
  expect(service.describe().problem).toContain('拒绝了这个密钥');

  const fixed = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher, true);
  await fixed.load();
  expect(fixed.canReadPages()).toBe(false);
});

async function openWithDeepSeek(direct: PublicPage | typeof fetchPublicPage) {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true, searchFetch: fetcher });
  const main = app.bots.list().find(bot => bot.isMain)!;
  app.capabilities.update(main.botId, app.capabilities.get(main.botId).revision, { web: true });
  await app.webSearch.connect('deepseek', KEY);
  requests = [];
  const directCalls: string[] = [];
  const web = new WebCapability(
    app.store,
    app.tasks,
    app.bots,
    app.capabilities,
    async (url, options) => {
      directCalls.push(url);
      return typeof direct === 'function' ? direct(url, options) : direct;
    },
    app.webSearch,
    app.webSearch
  );
  const task = app.tasks.send(main.botId, '读一下这篇文章', `fetch-${Math.random()}`);
  const read = (url = 'https://example.org/start') => web.invoke('web.fetch', { url }, task.runId);
  return { web, task, read, directCalls };
}

test('web_fetch falls back to DeepSeek when the site refuses the direct read, and counts it toward today', async () => {
  const { read, directCalls } = await openWithDeepSeek(page({ status: 403, text: 'Access denied', title: 'Denied' }));
  const result = await read();
  expect(directCalls).toEqual(['https://example.org/start']);
  // The page the direct read ended on is the one sent: every hop to it already passed the private-address check.
  expect(JSON.parse(requests.at(-1)!.body)).toEqual({ url: 'https://example.org/article' });
  expect(result.value).toMatchObject({
    finalUrl: 'https://example.org/article',
    title: 'DeepSeek 读到的标题',
    text: '# 正文\n\n内容',
    truncated: false,
  });
  expect(result.evidenceRefs).toHaveLength(1);
  // The model and the saved evidence both say who read the page.
  expect(result.value).toMatchObject({ readBy: 'deepseek' });
  const evidence = app!.store.get<WebEvidence>('web-evidence', result.evidenceRefs[0]);
  expect(evidence?.readBy).toBe('deepseek');
  expect(todaySearches(app!.store)).toBe(1);
});

async function reopen(): Promise<void> {
  await app!.close();
  app = undefined;
  await rm(join(dir, 'app'), { recursive: true, force: true });
}

test('a script-rendered shell falls back; a readable or plain short page never reaches DeepSeek', async () => {
  const shell = await openWithDeepSeek(page({ text: '请启用 JavaScript', scripted: true }));
  expect((await shell.read()).value).toMatchObject({ title: 'DeepSeek 读到的标题' });
  await reopen();

  const readable = await openWithDeepSeek(page());
  const direct = (await readable.read()).value;
  expect(direct).toMatchObject({ title: '原页面' });
  expect(direct).not.toHaveProperty('readBy');
  await reopen();

  // A short page without scripts is just short: sending it would cost a call for nothing.
  const short = await openWithDeepSeek(page({ text: '短页面', scripted: false }));
  expect((await short.read()).value).toMatchObject({ title: '原页面' });
  await reopen();

  const noContent = await openWithDeepSeek(page({ status: 204, text: '', scripted: true }));
  const blank = await noContent.read();
  expect(blank.value).toMatchObject({ title: '原页面' });
  expect(blank.evidenceRefs).toEqual([]);
  expect(app!.store.fetchedPages(noContent.task.botId, noContent.task.taskId)).toEqual([]);
  expect(requests).toEqual([]);
  expect(todaySearches(app!.store)).toBe(0);
});

test('a link with a query string or fragment never leaves for DeepSeek', async () => {
  for (const finalUrl of ['https://example.org/a?token=secret', 'https://example.org/a#access_token=secret']) {
    const signed = await openWithDeepSeek(page({ status: 403, finalUrl, text: 'Denied' }));
    expect((await signed.read()).value).toMatchObject({ text: 'Denied' });
    expect(requests).toEqual([]);
    await reopen();
  }
});

test('against a real local server: a refused page falls back, a redirect to a private address never does', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/refused') {
      res.writeHead(403, { 'content-type': 'text/html' });
      res.end('<title>Denied</title>Access denied');
    } else {
      res.writeHead(302, { location: `http://internal.test:${port}/secret` });
      res.end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  // The public name resolves to the test server; the redirect target resolves to a private address.
  const lookup = ((host: string, _options: unknown, callback: (error: Error | null, result: unknown) => void) => {
    callback(null, [{ address: host === 'public.test' ? '127.0.0.1' : '10.0.0.5', family: 4 }]);
  }) as unknown as typeof import('node:dns').lookup;
  const direct = (url: string, options?: FetchPageOptions) =>
    fetchPublicPage(url, { ...options, lookup, allowedPorts: [port], allowedAddresses: ['127.0.0.1'] });
  try {
    const { read } = await openWithDeepSeek(direct);
    expect((await read(`http://public.test:${port}/refused`)).value).toMatchObject({ readBy: 'deepseek' });
    expect(requests.map(r => r.url)).toEqual([FETCH_URL]);
    await expect(read(`http://public.test:${port}/redirect`)).rejects.toThrow();
    expect(requests.map(r => r.url)).toEqual([FETCH_URL]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('a DeepSeek answer is read with a running byte count and must be JSON', async () => {
  const service = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher);
  await service.connect('deepseek', KEY);
  let pulled = 0;
  const chunk = new Uint8Array(64 * 1024).fill(0x61);
  reply = () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += chunk.length;
      if (pulled > 10_000_000) controller.close();
      else controller.enqueue(chunk);
    },
  }), { headers: { 'content-type': 'application/json' } });
  await expect(service.readPage('https://example.org/big')).rejects.toThrow('暂时不可用');
  // Reading stops soon after 2 MB instead of downloading all 10 MB first.
  expect(pulled).toBeLessThan(3_000_000);

  reply = () => new Response(JSON.stringify({ title: 't', content: 'c' }), { headers: { 'content-type': 'text/html' } });
  await expect(service.readPage('https://example.org/html')).rejects.toThrow('暂时不可用');
});

test('DeepSeek text is cut to the same length as a direct read', async () => {
  reply = url => (url === SEARCH_URL ? json(searchAnswer) : json({ title: '长文', content: '字'.repeat(9000) }));
  const { read } = await openWithDeepSeek(page({ status: 503, text: '' }));
  const value = (await read()).value as { text: string; truncated: boolean };
  expect(value.text).toHaveLength(8000);
  expect(value.truncated).toBe(true);
});

test('no fallback at the daily limit, for a link with a password, or when DeepSeek fails', async () => {
  const limited = await openWithDeepSeek(page({ status: 403, text: 'Access denied', title: 'Denied' }));
  updateSearchBudget(app!.store, { dailyLimit: 0 });
  expect((await limited.read()).value).toMatchObject({ title: 'Denied', text: 'Access denied' });
  expect(requests).toEqual([]);
  updateSearchBudget(app!.store, { dailyLimit: 50 });
  await reopen();

  const secret = await openWithDeepSeek(page({ status: 403, finalUrl: 'https://user:pw@example.org/a', text: 'Denied' }));
  expect((await secret.read()).value).toMatchObject({ text: 'Denied' });
  expect(requests).toEqual([]);
  await reopen();

  reply = url => (url === SEARCH_URL ? json(searchAnswer) : json({ error: { message: 'blocked', type: 'x', code: 'x' } }, 404));
  const failing = await openWithDeepSeek(page({ status: 403, text: 'Access denied', title: 'Denied' }));
  const blocked = await failing.read();
  expect(blocked.value).toMatchObject({ title: 'Denied' });
  expect(blocked.evidenceRefs).toEqual([]);
  expect(app!.store.fetchedPages(failing.task.botId, failing.task.taskId)).toEqual([]);
  expect(requests).toHaveLength(1);
  // A failed request is not billed, but like a failed search it still counts toward today's limit.
  expect(todaySearches(app!.store)).toBe(1);
  const rows = app!.store.db
    .prepare("SELECT status FROM capability_calls WHERE name = 'web.fetch.deepseek'")
    .all();
  expect(rows).toEqual([{ status: 'failed' }]);
});

test('the settings card lists DeepSeek and says what is sent to it', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { SearchSettingsView } = await import('../web/src/SearchSettings');
  const { SEARCH_PROVIDERS } = await import('../src/connectors/web-search.js');
  const base = { busy: false, error: '', onEdit() {}, onConnect() {}, onDisconnect() {}, onLimit() {} };
  const state = { providers: SEARCH_PROVIDERS, current: null, overridden: false, active: null, lastOutcome: null };
  const html = renderToStaticMarkup(createElement(SearchSettingsView, { ...base, state }));
  expect(html).toContain('DeepSeek');
  expect(html).toContain('搜索词和直接读不了的网页地址会发送给 DeepSeek（带参数的链接不发送）');
  const form = renderToStaticMarkup(createElement(SearchSettingsView, { ...base, editing: 'deepseek', state }));
  expect(form).toContain('https://platform.deepseek.com/api_keys');
});
