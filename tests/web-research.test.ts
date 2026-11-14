import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { FauxSearchProvider } from '../src/connectors/search.js';
import type { SearchFetch } from '../src/connectors/web-search.js';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain.js';
import { classifyTask, ROUTING_POLICY_VERSION } from '../src/models/routing/policy.js';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';

const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const RELEASE = 'https://www.minimax.io/blog/minimax-m3';

let dir: string;
let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
let seq = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-web-research-'));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-r',
    models: [{ id: 'r1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

function systemOf(context: Context): string {
  return JSON.stringify(context.messages.filter(m => m.role === 'system'));
}

function call(name: string, args: Parameters<typeof fauxToolCall>[1], id: string) {
  return fauxAssistantMessage(fauxToolCall(name, args, { id }), { stopReason: 'toolUse' });
}

const offlineSearch = new FauxSearchProvider({
  minimax: [{ title: 'MiniMax M3 release', url: RELEASE, snippet: 'MiniMax M3 is released' }],
});

type PageFetch = NonNullable<Parameters<typeof openApplication>[0]['pageFetch']>;

async function open(
  options: { handle?: FauxProviderHandle; searchFetch?: SearchFetch; search?: boolean; pageFetch?: PageFetch } = {}
) {
  app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testSimulation: true,
    ...(options.handle ? { testProviders: [options.handle.provider] } : {}),
    ...(options.search ? { searchProvider: offlineSearch } : {}),
    ...(options.searchFetch ? { searchFetch: options.searchFetch } : {}),
    pageFetch: options.pageFetch ?? (async url => ({
      finalUrl: url,
      status: 200,
      contentType: 'text/html',
      title: 'MiniMax M3 release',
      text: 'MiniMax M3 was released on 2026-06-01 with a 1M context window.',
      truncated: false,
    })),
  });
  return app;
}

async function send(application: Application, botId: string, prompt: string): Promise<TaskRecord> {
  const task = application.tasks.send(botId, prompt, `wr-${seq++}`);
  await application.waitForTask(task.taskId, WAIT_MS);
  return application.tasks.get(task.taskId);
}

function mainBot(application: Application): BotDefinition {
  return application.bots.list().find(bot => bot.isMain) as BotDefinition;
}

test('a new bot and an old bot without a record have web on', async () => {
  const application = await open();
  expect(application.capabilities.get(mainBot(application).botId).web).toBe(true);
  const created = application.bots.create({ name: '研究助手', purpose: '查资料' }, 'wr-bot').bot;
  expect(application.capabilities.get(created.botId).web).toBe(true);
});

test('a task admitted without the capability service uses the same web default', () => {
  const store = new ProductStore(join(dir, 'bare.sqlite'));
  try {
    const bots = new BotService(store);
    const bot = bots.create({ name: '裸助手', purpose: '测试' }, 'wr-bare').bot;
    const task = new TaskService(store, bots, 10, 0).send(bot.botId, '你好', 'wr-bare-send');
    expect(task.capabilities?.web).toBe(true);
  } finally {
    store.close();
  }
});

test('explicit off survives the new default', async () => {
  const application = await open();
  const botId = mainBot(application).botId;
  const current = application.capabilities.get(botId);
  application.capabilities.update(botId, current.revision, { web: false });
  expect(application.capabilities.get(botId).web).toBe(false);
  const task = await send(application, botId, '你好');
  expect(task.capabilities?.web).toBe(false);
});

test('web no longer forces the strong tier', async () => {
  const application = await open();
  const task = await send(application, mainBot(application).botId, '你好');
  expect(task.capabilities?.web).toBe(true);
  expect(classifyTask(task)).toBe('fast');
  expect(classifyTask({ ...task, origin: 'delegation' })).toBe('strong');
  expect(ROUTING_POLICY_VERSION).toBe(8);
});

test('research instruction appears when search is available', async () => {
  const handle = fake();
  const prompts: string[] = [];
  const capture: FauxResponseFactory = async context => {
    prompts.push(systemOf(context));
    return fauxAssistantMessage(fauxText('好的'));
  };
  handle.appendResponses([capture]);
  const application = await open({ handle, search: true });
  await send(application, mainBot(application).botId, '帮我对比下两个新模型');
  expect(prompts[0]).toContain('先用 web_search 搜索');
  expect(prompts[0]).not.toContain('最多返回 5 条候选');
  expect(prompts[0]).not.toContain('现在无法联网搜索');
});

test('GET /api/status reports the active search provider', async () => {
  const exaOnly: SearchFetch = async () => new Response('{}', { status: 503 });
  const application = await open({ searchFetch: exaOnly });
  server = await createHttpServer(application);
  const res = await server.inject({ method: 'GET', url: '/api/status' });
  expect(res.json().webSearch).toEqual({
    state: 'available',
    provider: 'exa',
    name: 'Exa 公共搜索（免费，境外服务，需要能访问外网）',
  });
  const search = await server.inject({ method: 'GET', url: '/api/search' });
  expect(search.json().active).toEqual({ provider: 'exa', name: 'Exa 公共搜索（免费，境外服务，需要能访问外网）' });
});

test('when every search provider fails, the model is told why in Chinese', async () => {
  const handle = fake();
  const results: string[] = [];
  handle.appendResponses([
    call('web_search', { query: 'minimax M3.1 Flash' }, 's9'),
    async context => {
      const last = context.messages.at(-1);
      results.push(last && last.role === 'toolResult' ? JSON.stringify(last.content) : '');
      return fauxAssistantMessage(fauxText('现在无法联网搜索'));
    },
  ]);
  const offline: SearchFetch = async () => {
    throw new TypeError('fetch failed');
  };
  const application = await open({ handle, searchFetch: offline });
  await send(application, mainBot(application).botId, '帮我对比下两个新模型');
  expect(results[0]).toContain('现在无法联网搜索');
  expect(results[0]).not.toContain('Capability unavailable');
});

test('a research turn searches, fetches and cites', async () => {
  const handle = fake();
  handle.appendResponses([
    call('web_search', { query: 'minimax M3 release' }, 's1'),
    call('web_fetch', { url: RELEASE }, 'f1'),
    fauxAssistantMessage(fauxText(`MiniMax M3 于 2026-06-01 发布，上下文 1M（[MiniMax M3 release](${RELEASE})）。`)),
  ]);
  const application = await open({ handle, search: true });
  const task = await send(application, mainBot(application).botId, '帮我看看 minimax M3 什么时候发布的');
  expect(task.status).toBe('succeeded');
  expect(task.response).toContain(`](${RELEASE})`);
  expect(application.tasks.steps(task.taskId).map(s => [s.label, s.status])).toEqual([
    ['联网搜索', 'succeeded'],
    ['读取网页', 'succeeded'],
  ]);
});

function lastToolResult(context: Context): { text: string; isError: boolean } {
  const last = context.messages.at(-1);
  if (!last || last.role !== 'toolResult') return { text: '', isError: false };
  return { text: JSON.stringify(last.content), isError: last.isError === true };
}

// 2026-10-23 real check: refused calls came back as a non-error 'Capability unavailable', the steps showed success
// and the model kept searching until the request cap.
test('a search past the per-task limit is a failed step that tells the model to answer with what it has', async () => {
  const handle = fake();
  const seen: { text: string; isError: boolean }[] = [];
  handle.appendResponses([
    ...[1, 2, 3, 4, 5].map(n => call('web_search', { query: `minimax ${n}` }, `q${n}`)),
    async context => {
      seen.push(lastToolResult(context));
      return fauxAssistantMessage(fauxText('按已有结果回答'));
    },
  ]);
  const application = await open({ handle, search: true });
  const task = await send(application, mainBot(application).botId, '帮我查一下 minimax 的新模型');
  expect(seen[0].isError).toBe(true);
  expect(seen[0].text).toContain('本任务已搜索 4 次');
  expect(seen[0].text).not.toContain('Capability unavailable');
  expect(application.tasks.steps(task.taskId).map(s => s.status)).toEqual([
    'succeeded', 'succeeded', 'succeeded', 'succeeded', 'failed',
  ]);
});

test('a page that cannot be read is a failed step with the reason', async () => {
  const handle = fake();
  const seen: { text: string; isError: boolean }[] = [];
  handle.appendResponses([
    call('web_fetch', { url: RELEASE }, 'f9'),
    async context => {
      seen.push(lastToolResult(context));
      return fauxAssistantMessage(fauxText('这个网页读不到'));
    },
  ]);
  const refused: PageFetch = async () => {
    throw new Error('禁止访问私有或保留网络地址: 198.18.24.130');
  };
  const application = await open({ handle, pageFetch: refused });
  const task = await send(application, mainBot(application).botId, '读一下这个网页');
  expect(seen[0].isError).toBe(true);
  expect(seen[0].text).toContain('网页读取失败：禁止访问私有或保留网络地址');
  expect(application.tasks.steps(task.taskId).map(s => [s.label, s.status])).toEqual([['读取网页', 'failed']]);
});

