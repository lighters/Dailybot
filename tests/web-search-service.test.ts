import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { WebSearchService, SEARCH_CREDENTIALS_FILE, type SearchFetch } from '../src/connectors/web-search.js';

// Web search had no real provider at all (only a test double), so research answers came without sources. The user
// connects their own search API key on this Mac; nothing ships with a key.
const KEY = 'tvly-test-key-123';

let dir: string;
let app: Application | undefined;
let requests: { url: string; method: string; headers: Headers; body: string }[];
let reply: (url: URL) => Response;

const fetcher: SearchFetch = async (input, init) => {
  const url = new URL(input);
  const headers = new Headers(init?.headers);
  requests.push({ url: url.href, method: init?.method ?? 'GET', headers, body: String(init?.body ?? '') });
  return reply(url);
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-websearch-'));
  requests = [];
  reply = url => url.hostname === 'api.tavily.com'
    ? json({ results: [{ title: '中华医学会眼科学分会', url: 'https://example.org/cma-eye', content: '全国性学术组织' }] })
    : json({ web: { results: [
      { title: 'Brave &amp; 结果', url: 'https://example.org/brave', description: '<strong>眼科</strong> 摘要' },
      { title: '不是网页', url: 'javascript:alert(1)', description: 'x' },
    ] } });
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

test('Tavily and Brave answers become the same search hits, with the key only in the request header', async () => {
  const service = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher);
  await service.connect('tavily', KEY);
  expect(service.available()).toBe(true);
  expect(service.id).toBe('tavily');
  const hits = await service.search('全国眼科学会', { limit: 5 });
  expect(hits).toEqual([{ title: '中华医学会眼科学分会', url: 'https://example.org/cma-eye', snippet: '全国性学术组织' }]);
  const tavily = requests.at(-1)!;
  expect(tavily).toMatchObject({ url: 'https://api.tavily.com/search', method: 'POST' });
  expect(tavily.headers.get('authorization')).toBe(`Bearer ${KEY}`);
  expect(JSON.parse(tavily.body)).toMatchObject({ query: '全国眼科学会', max_results: 5 });
  expect(tavily.body).not.toContain(KEY);

  await service.connect('brave', 'brave-key');
  expect(service.id).toBe('brave');
  // Markup and non-web links from a result never reach the model.
  const braveHits = await service.search('眼科', { limit: 3 });
  expect(braveHits).toEqual([{ title: 'Brave & 结果', url: 'https://example.org/brave', snippet: '眼科 摘要' }]);
  const brave = requests.at(-1)!;
  expect(brave.url).toBe('https://api.search.brave.com/res/v1/web/search?q=%E7%9C%BC%E7%A7%91&count=3');
  expect(brave.headers.get('x-subscription-token')).toBe('brave-key');

  // One provider at a time; the file is private to this user.
  const stored = JSON.parse(await readFile(join(dir, SEARCH_CREDENTIALS_FILE), 'utf8'));
  expect(Object.keys(stored)).toEqual(['brave']);
});

test('a rejected key is not saved and the reason is readable; disconnecting turns search off', async () => {
  reply = () => json({ detail: 'unauthorized' }, 401);
  const service = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher);
  await expect(service.connect('tavily', 'bad')).rejects.toThrow('密钥无效');
  expect(service.available()).toBe(false);

  reply = () => json({ results: [] });
  await service.connect('tavily', KEY);
  await service.disconnect();
  expect(service.available()).toBe(false);
  await expect(service.search('x', { limit: 1 })).rejects.toThrow('未连接搜索服务');
});

test('over HTTP: the key is set only from this computer, never echoed, and web_search becomes available', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, searchFetch: fetcher });
  const server = await createHttpServer(app);
  const before = (await server.inject({ method: 'GET', url: '/api/search' })).json();
  expect(before.current).toBeNull();
  expect(before.providers.map((p: { id: string }) => p.id)).toEqual(['tavily', 'brave', 'deepseek']);
  // Without a key, search still works through the built-in chain (no model account here, so Exa).
  expect((await server.inject({ method: 'GET', url: '/api/status' })).json().webSearch).toMatchObject({
    state: 'available',
    provider: 'exa',
  });

  const connected = await server.inject({ method: 'PUT', url: '/api/search', payload: { provider: 'tavily', key: KEY } });
  expect(connected.statusCode, connected.body).toBe(200);
  expect(connected.json().current).toMatchObject({ provider: 'tavily', name: 'Tavily' });
  expect((await server.inject({ method: 'GET', url: '/api/status' })).json().webSearch).toMatchObject({
    state: 'available',
    provider: 'user',
    name: 'Tavily（你填写的密钥）',
  });
  for (const body of [connected.body, (await server.inject({ method: 'GET', url: '/api/search' })).body]) {
    expect(body).not.toContain(KEY);
  }
  expect(JSON.stringify(app.store.eventsAfter(0))).not.toContain(KEY);

  const bad = await server.inject({ method: 'PUT', url: '/api/search', payload: { provider: 'google', key: KEY } });
  expect(bad.statusCode).toBe(400);
  const removed = await server.inject({ method: 'DELETE', url: '/api/search' });
  expect(removed.json().current).toBeNull();
  await server.close();
});

test('a live run with web reading on is given web_search before and after a key is connected', async () => {
  const { fauxAssistantMessage, fauxProvider, fauxText } = await import('@earendil-works/pi-ai/providers/faux');
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const handle = fauxProvider({
    provider: 'fake-search',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...zero, input: 1, output: 1 } }],
  });
  const tools: string[][] = [];
  const answer = () => async (context: { messages: { role: string; toolsAdded?: { name: string }[] }[] }) => {
    tools.push(context.messages.filter(m => m.role === 'system').flatMap(m => m.toolsAdded ?? []).map(t => t.name));
    return fauxAssistantMessage(fauxText('好的'));
  };
  handle.appendResponses([answer(), answer()]);
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider], searchFetch: fetcher });
  const main = app.bots.list().find(bot => bot.isMain)!;
  app.capabilities.update(main.botId, app.capabilities.get(main.botId).revision, { web: true });
  const before = app.tasks.send(main.botId, '查一下眼科学会', 'ws-1');
  await app.waitForTask(before.taskId, 10_000);
  await app.webSearch.connect('tavily', KEY);
  const after = app.tasks.send(main.botId, '再查一下眼科学会', 'ws-2');
  await app.waitForTask(after.taskId, 10_000);
  expect(tools[0]).toContain('web_search');
  expect(tools[1]).toContain('web_search');
});

test('the settings card lists both services, offers the key form, and names the built-in search in use', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { SearchSettingsView } = await import('../web/src/SearchSettings');
  const { SEARCH_PROVIDERS } = await import('../src/connectors/web-search.js');
  const base = { busy: false, error: '', onEdit() {}, onConnect() {}, onDisconnect() {}, onLimit() {} };
  const exa = { provider: 'exa' as const, name: 'Exa 公共搜索（免费，境外服务，需要能访问外网）' };
  const empty = { providers: SEARCH_PROVIDERS, current: null, overridden: false, active: exa, lastOutcome: null };
  const none = renderToStaticMarkup(createElement(SearchSettingsView, { ...base, state: empty }));
  expect(none).toContain('联网搜索');
  expect(none).toContain('Tavily');
  expect(none).toContain('Brave Search');
  expect(none).toContain('现在使用：Exa 公共搜索（免费，境外服务，需要能访问外网）');
  expect(none).toContain('搜索词会发送给它');
  expect(none).not.toContain('只能读取你给出的网页链接');
  const failed = renderToStaticMarkup(createElement(SearchSettingsView, {
    ...base,
    state: { ...empty, lastOutcome: { state: 'failed', provider: 'exa', at: '2026-10-21T01:00:00.000Z' } },
  }));
  expect(failed).toContain('上次搜索没有成功');
  const userFailed = renderToStaticMarkup(createElement(SearchSettingsView, {
    ...base,
    state: { ...empty, current: { provider: 'tavily', name: 'Tavily' }, failing: ['user'] },
  }));
  expect(userFailed).toContain('你填写的密钥上次搜索失败');
  const allFailed = renderToStaticMarkup(createElement(SearchSettingsView, {
    ...base,
    state: {
      ...empty,
      current: { provider: 'tavily', name: 'Tavily' },
      failing: ['user', 'exa'],
      lastOutcome: { state: 'failed', provider: 'exa', at: '2026-10-21T01:00:00.000Z' },
    },
  }));
  expect(allFailed).toContain('你填写的密钥上次搜索失败');
  expect(allFailed).not.toContain('上次搜索没有成功');
  expect(none).toContain('可能按次计费');
  const form = renderToStaticMarkup(createElement(SearchSettingsView, {
    ...base, editing: 'tavily', state: empty,
  }));
  expect(form).toContain('type="password"');
  expect(form).toContain('去申请密钥');
  const connected = renderToStaticMarkup(createElement(SearchSettingsView, {
    ...base, state: { ...empty, current: { provider: 'brave', name: 'Brave Search' } },
  }));
  expect(connected).toContain('已连接，助手搜索时使用它');
  const withUsage = renderToStaticMarkup(createElement(SearchSettingsView, {
    ...base, state: { ...empty, usage: { today: 3, dailyLimit: 50 } },
  }));
  expect(withUsage).toContain('今天已搜索 3 / 50 次');
  expect(withUsage).toContain('用你的密钥或模型账号搜索时，也会占用那边的额度');
  expect(withUsage).not.toContain('每次搜索都占用你在服务商的额度');
  expect(withUsage).toContain('aria-label="每日联网搜索上限"');
  expect(connected).toContain('断开');
  const failing = renderToStaticMarkup(createElement(SearchSettingsView, {
    ...base, state: {
      providers: SEARCH_PROVIDERS, current: { provider: 'tavily', name: 'Tavily' }, overridden: false,
      problem: '搜索服务拒绝了这个密钥（密钥无效或已过期）',
    },
  }));
  expect(failing).toContain('上次搜索失败：搜索服务拒绝了这个密钥');
  expect(failing).not.toContain('已连接，助手搜索时使用它');
});

test('Brave answers a wrong key with 422, read as a rejected key; a host with a fixed provider refuses a key', async () => {
  reply = () => json({ type: 'ErrorResponse', error: { code: 'SUBSCRIPTION_TOKEN_INVALID' } }, 422);
  const service = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher);
  await expect(service.connect('brave', 'typo')).rejects.toThrow('密钥无效');
  const fixed = new WebSearchService(join(dir, 'other.json'), fetcher, true);
  await expect(fixed.connect('tavily', KEY)).rejects.toThrow('环境变量指定了搜索服务');
  expect(requests).toHaveLength(1);
});

test('searches stop for the day at the daily limit, which the user can change within a range', async () => {
  const { WebCapability, readSearchBudget, todaySearches, updateSearchBudget } = await import('../src/capabilities/web.js');
  const { FauxSearchProvider } = await import('../src/connectors/search.js');
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const main = app.bots.list().find(bot => bot.isMain)!;
  app.capabilities.update(main.botId, app.capabilities.get(main.botId).revision, { web: true });
  const provider = new FauxSearchProvider({ 眼科: [{ title: '眼科学会', url: 'https://example.org/a', snippet: 's' }] });
  const web = new WebCapability(app.store, app.tasks, app.bots, app.capabilities, undefined, provider);
  expect(readSearchBudget(app.store).dailyLimit).toBe(50);
  expect(() => updateSearchBudget(app!.store, { dailyLimit: 5000 })).toThrow('0–1000');
  updateSearchBudget(app.store, { dailyLimit: 2 });

  const search = async (requestId: string) => {
    const task = app!.tasks.send(main.botId, '查眼科学会', requestId);
    return web.invoke('web.search', { query: '眼科' }, task.runId);
  };
  await search('b1');
  await search('b2');
  expect(todaySearches(app.store)).toBe(2);
  await expect(search('b3')).rejects.toThrow('今日联网搜索已达上限（2 次）。今天不要再调用 web_search');
  expect(todaySearches(app.store)).toBe(2);

  const server = await createHttpServer(app);
  const described = (await server.inject({ method: 'GET', url: '/api/search' })).json();
  expect(described.usage).toEqual({ today: 2, dailyLimit: 2 });
  const changed = await server.inject({ method: 'PUT', url: '/api/search/budget', payload: { dailyLimit: 10 } });
  expect(changed.json().usage).toEqual({ today: 2, dailyLimit: 10 });
  expect((await server.inject({ method: 'PUT', url: '/api/search/budget', payload: { dailyLimit: -1 } })).statusCode).toBe(400);
  await server.close();
});

test('a search with no service connected is refused without using up the daily limit', async () => {
  const { WebCapability, todaySearches } = await import('../src/capabilities/web.js');
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true, searchFetch: fetcher });
  const main = app.bots.list().find(bot => bot.isMain)!;
  app.capabilities.update(main.botId, app.capabilities.get(main.botId).revision, { web: true });
  const web = new WebCapability(app.store, app.tasks, app.bots, app.capabilities, undefined, app.webSearch);
  const task = app.tasks.send(main.botId, '查眼科学会', 'none-1');
  await expect(web.invoke('web.search', { query: '眼科' }, task.runId)).rejects.toThrow();
  expect(todaySearches(app.store)).toBe(0);
});

test('a key rejected or out of quota during a search is reported with what to do, and shown in settings until it works', async () => {
  const service = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher);
  await service.connect('tavily', KEY);
  reply = () => json({ detail: 'unauthorized' }, 401);
  await expect(service.search('眼科', { limit: 1 })).rejects.toThrow('设置 → 连接 → 联网搜索里更换密钥');
  expect(service.describe().problem).toContain('拒绝了这个密钥');
  reply = () => json({ detail: 'limit' }, 432);
  await expect(service.search('眼科', { limit: 1 })).rejects.toThrow('换一个搜索服务');
  expect(service.describe().problem).toContain('额度已用完');
  reply = () => json({ results: [] });
  await service.search('眼科', { limit: 1 });
  expect(service.describe().problem).toBeUndefined();
});

test('the assistant is told why a search failed when the key is rejected, not just that search is unavailable', async () => {
  const { WebCapability } = await import('../src/capabilities/web.js');
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true, searchFetch: fetcher });
  const main = app.bots.list().find(bot => bot.isMain)!;
  app.capabilities.update(main.botId, app.capabilities.get(main.botId).revision, { web: true });
  await app.webSearch.connect('tavily', KEY);
  reply = () => json({ detail: 'unauthorized' }, 401);
  const web = new WebCapability(app.store, app.tasks, app.bots, app.capabilities, undefined, app.webSearch);
  const task = app.tasks.send(main.botId, '查眼科学会', 'rejected-1');
  await expect(web.invoke('web.search', { query: '眼科' }, task.runId)).rejects.toThrow('拒绝了这个密钥');
  reply = () => {
    throw new TypeError('fetch failed');
  };
  await expect(web.invoke('web.search', { query: '眼科' }, task.runId)).rejects.toThrow('搜索服务暂时不可用');
  const rows = app.store.db.prepare("SELECT status FROM capability_calls WHERE run_id = ? AND name = 'web.search'").all(task.runId);
  expect(rows).toEqual([{ status: 'failed' }, { status: 'failed' }]);
});

test('a search still running on the old key does not mark a newly connected key as failing', async () => {
  let release = () => {};
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  // The old key is rejected, the new one works; the old key's search answers only after the reconnect.
  const byKey: SearchFetch = async (_input, init) => {
    const old = new Headers(init?.headers).get('authorization') === `Bearer ${KEY}`;
    if (!old) return json({ results: [] });
    await held;
    return json({ detail: 'unauthorized' }, 401);
  };
  const service = new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), byKey);
  reply = () => json({ results: [] });
  await new WebSearchService(join(dir, SEARCH_CREDENTIALS_FILE), fetcher).connect('tavily', KEY);
  await service.load();
  const old = service.search('眼科', { limit: 1 });
  await service.connect('tavily', 'tvly-new-key');
  release();
  await expect(old).rejects.toThrow('拒绝了这个密钥');
  expect(service.describe().problem).toBeUndefined();
});
