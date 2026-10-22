import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FauxSearchProvider,
  searchProviderFromEnv,
  type SearchHit,
} from '../src/connectors/search.js';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { BotCapabilityService } from '../src/bots/capabilities.js';
import { WebCapability } from '../src/capabilities/web.js';
import { AppError } from '../src/contracts/domain.js';

describe('search provider and web_search capability', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dailybot-search-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('searchProviderFromEnv resolves environment variable', () => {
    expect(searchProviderFromEnv({})).toBeUndefined();
    expect(searchProviderFromEnv({ DAILYBOT_SEARCH_PROVIDER: '' })).toBeUndefined();

    const faux = searchProviderFromEnv({ DAILYBOT_SEARCH_PROVIDER: 'faux' });
    expect(faux).toBeDefined();
    expect(faux?.id).toBe('faux');

    expect(() =>
      searchProviderFromEnv({ DAILYBOT_SEARCH_PROVIDER: 'unknown_provider' })
    ).toThrow('未知搜索提供方');
  });

  it('FauxSearchProvider returns matched fixtures and limits results', async () => {
    const hits: SearchHit[] = [
      { title: 'Node 24 Release', url: 'https://nodejs.org/en/blog/release/v24', snippet: 'Node.js 24 details' },
      { title: 'Node Security', url: 'https://nodejs.org/en/security', snippet: 'Security updates' },
      { title: 'Other News', url: 'https://example.com/news', snippet: 'General news' },
    ];
    const provider = new FauxSearchProvider({ 'node': hits });
    const res = await provider.search('node', { limit: 2 });
    expect(res.length).toBe(2);
    expect(res[0].title).toBe('Node 24 Release');

    const empty = await provider.search('python', { limit: 5 });
    expect(empty).toEqual([]);
  });

  it('capability blocks when web is off, revoked mid-task, or without provider', async () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const caps = new BotCapabilityService(store, bots);
    const { bot } = bots.create({ name: 'SearchBot', purpose: 'Research' }, 'req-1');
    const tasks = new TaskService(store, bots, 10, 0, undefined, caps);

    const provider = new FauxSearchProvider({
      'node': [
        { title: 'Node 24', url: 'https://nodejs.org/24', snippet: 'Node v24' },
      ],
    });

    // 1. Without provider (web switched off by the user, so step 2 also covers web off)
    caps.update(bot.botId, 0, { web: false });
    const taskRecord1 = tasks.send(bot.botId, 'search node', 'req-send-1');
    const webCapNoProvider = new WebCapability(store, tasks, bots, caps);
    await expect(
      webCapNoProvider.invoke('web.search', { query: 'node' }, taskRecord1.runId)
    ).rejects.toThrow();

    // 2. Web capability off (web: false)
    const webCap = new WebCapability(
      store,
      tasks,
      bots,
      caps,
      undefined,
      provider
    );
    await expect(
      webCap.invoke('web.search', { query: 'node' }, taskRecord1.runId)
    ).rejects.toThrow();

    // 3. Enable web
    caps.update(bot.botId, 1, { web: true });
    const taskRecord2 = tasks.send(bot.botId, 'search with web', 'req-send-2');
    const res = await webCap.invoke('web.search', { query: 'node' }, taskRecord2.runId);
    expect(res.evidenceRefs).toEqual([]);
    const hits = (res.value as { hits: SearchHit[] }).hits;
    expect(hits.length).toBe(1);
    expect(hits[0].title).toBe('Node 24');

    // 4. Revoke web mid-task
    caps.update(bot.botId, 2, { web: false });
    await expect(
      webCap.invoke('web.search', { query: 'node' }, taskRecord2.runId)
    ).rejects.toThrow();
  });

  it("passes the search service's own message on, but never a raw error's text", async () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const caps = new BotCapabilityService(store, bots);
    const { bot } = bots.create({ name: 'SearchBot', purpose: 'Research' }, 'req-1');
    caps.update(bot.botId, 0, { web: true });
    const tasks = new TaskService(store, bots, 10, 0, undefined, caps);
    const task = tasks.send(bot.botId, 'search', 'req-send');
    let failure: Error = new AppError('搜索服务暂时都不可用，请稍后再试。', 502);
    const provider = {
      id: 'failing',
      search: async (): Promise<SearchHit[]> => {
        throw failure;
      },
    };
    const webCap = new WebCapability(store, tasks, bots, caps, undefined, provider);

    await expect(webCap.invoke('web.search', { query: 'q' }, task.runId)).rejects.toThrow(
      '搜索服务暂时都不可用，请稍后再试。'
    );
    failure = new Error('vendor said: key sk-123 is invalid');
    await expect(webCap.invoke('web.search', { query: 'q' }, task.runId)).rejects.toThrow('Capability unavailable');
  });

  it('enforces per-task cap of 4 calls for web.search', async () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const caps = new BotCapabilityService(store, bots);
    const { bot } = bots.create({ name: 'SearchBot', purpose: 'Research' }, 'req-1');
    caps.update(bot.botId, 0, { web: true });
    const tasks = new TaskService(store, bots, 10, 0, undefined, caps);
    const task = tasks.send(bot.botId, 'search multiple times', 'req-send');

    const provider = new FauxSearchProvider({
      'query': [{ title: 'Hit', url: 'https://hit.com', snippet: 'hit' }],
    });
    const webCap = new WebCapability(
      store,
      tasks,
      bots,
      caps,
      undefined,
      provider
    );

    for (let i = 0; i < 4; i++) {
      const res = await webCap.invoke('web.search', { query: 'query' }, task.runId);
      expect((res.value as { hits: SearchHit[] }).hits.length).toBe(1);
    }

    // 5th call should be blocked (limit is 4)
    await expect(
      webCap.invoke('web.search', { query: 'query' }, task.runId)
    ).rejects.toThrow();
  });

  it('GET /api/status reports the built-in chain or the host-fixed provider', async () => {
    const { openApplication } = await import('../src/app/bootstrap.js');
    const { createHttpServer } = await import('../src/api/routes.js');

    // 1. Without search provider
    const appWithout = await openApplication({
      dataDir: join(tempDir, 'no-search'),
      delayMs: 1,
    });
    const serverWithout = await createHttpServer(appWithout);
    const resWithout = await serverWithout.inject({
      method: 'GET',
      url: '/api/status',
    });
    expect(resWithout.statusCode).toBe(200);
    expect(resWithout.json().webSearch).toMatchObject({ state: 'available', provider: 'exa' });
    await serverWithout.close();
    await appWithout.close();

    // 2. With faux search provider
    const appWith = await openApplication({
      dataDir: join(tempDir, 'with-search'),
      delayMs: 1,
      searchProvider: new FauxSearchProvider(),
    });
    const serverWith = await createHttpServer(appWith);
    const resWith = await serverWith.inject({
      method: 'GET',
      url: '/api/status',
    });
    expect(resWith.statusCode).toBe(200);
    expect(resWith.json().webSearch).toEqual({ state: 'available', provider: 'faux' });
    await serverWith.close();
    await appWith.close();
  });

  it('web_search returns hits and web_fetch generates evidence for candidate', async () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const caps = new BotCapabilityService(store, bots);
    const { bot } = bots.create({ name: 'Researcher', purpose: 'Web research' }, 'req-1');
    caps.update(bot.botId, 0, { web: true });
    const tasks = new TaskService(store, bots, 10, 0, undefined, caps);
    const task = tasks.send(bot.botId, 'find dailybot docs', 'req-send');

    const provider = new FauxSearchProvider({
      'dailybot': [
        {
          title: 'Dailybot Docs',
          url: 'https://example.com/docs',
          snippet: 'Official Dailybot documentation',
        },
      ],
    });
    const mockFetcher = async (url: string) => ({
      finalUrl: url,
      status: 200,
      contentType: 'text/html',
      title: 'Dailybot Docs',
      text: 'Detailed documentation content for Dailybot.',
      truncated: false,
    });

    const webCap = new WebCapability(
      store,
      tasks,
      bots,
      caps,
      mockFetcher,
      provider
    );

    // 1. web.search returns hits without creating evidence
    const searchRes = await webCap.invoke(
      'web.search',
      { query: 'dailybot' },
      task.runId
    );
    expect(searchRes.evidenceRefs).toEqual([]);
    const hits = (searchRes.value as { hits: SearchHit[] }).hits;
    expect(hits.length).toBe(1);
    expect(hits[0].url).toBe('https://example.com/docs');

    // 2. web.fetch on candidate url produces evidence
    const fetchRes = await webCap.invoke(
      'web.fetch',
      { url: hits[0].url },
      task.runId
    );
    expect(fetchRes.evidenceRefs.length).toBe(1);
    const evidenceId = fetchRes.evidenceRefs[0];
    const evidence = store.get<{ url: string; title: string }>('web-evidence', evidenceId);
    expect(evidence?.url).toBe('https://example.com/docs');
    expect(evidence?.title).toBe('Dailybot Docs');
  });
});
