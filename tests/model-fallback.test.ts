import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createAssistantMessageEventStream, ModelsError, type Provider } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { chatArtifact } from '../src/artifacts/chat-artifact.js';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain.js';
import { updateBudgetSettings } from '../src/models/budget-settings.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';

const WAIT_MS = 10_000;
const ALL_FAILED = '所有可用模型暂时不可用，请检查模型连接';
const CONTEXT_WINDOW = 128_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const FREE_ERROR_HEADER = 'x-dailybot-free-error';

let dir: string;
let server: Server;
let baseUrl: string;
let app: Application | undefined;
let requestSeq = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-fallback-'));
  // Answers every request with the status named in its path, so fetch-level status tracing is exercised.
  // An optional second segment is sent as the free gateway's error header.
  server = createServer((req, res) => {
    const [status, freeError] = (req.url ?? '').slice(1).split('/');
    res.writeHead(Number(status), freeError ? { [FREE_ERROR_HEADER]: freeError } : {});
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

function fake(provider: string, modelId: string, outputPrice: number): FauxProviderHandle {
  return fauxProvider({
    provider,
    models: [{ id: modelId, reasoning: false, contextWindow: CONTEXT_WINDOW, cost: { ...ZERO_COST, input: 1, output: outputPrice } }],
  });
}

function httpFailure(status: number, message = `upstream status ${status}`, freeError?: string): FauxResponseFactory {
  return async (_context, options) => {
    await options?.fetch?.(`${baseUrl}/${status}${freeError ? `/${freeError}` : ''}`);
    throw new Error(message);
  };
}

const reply = (text: string) => fauxAssistantMessage(fauxText(text));

async function open(providers: Provider[], testHooks?: TestHooks): Promise<Application> {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: providers, testHooks });
  return app;
}

async function run(application: Application, prompt = '你好'): Promise<TaskRecord> {
  const main = application.bots.list().find((bot) => bot.isMain) as BotDefinition;
  const task = application.tasks.send(main.botId, prompt, `fallback-${requestSeq++}`);
  await application.waitForTask(task.taskId, WAIT_MS);
  return application.tasks.get(task.taskId);
}

function calls(application: Application) {
  return application.store.db
    .prepare('SELECT provider, model_id, tier, attempt, status, fallback_reason FROM calls ORDER BY rowid')
    .all();
}

test('pre-stream failure falls back to the next candidate and both attempts are reserved', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  a.appendResponses([httpFailure(429)]);
  b.appendResponses([reply('来自 b 的回复')]);
  const application = await open([a.provider, b.provider]);
  const task = await run(application);
  expect(task.status).toBe('succeeded');
  expect(task.response).toContain('来自 b 的回复');
  expect(calls(application)).toEqual([
    { provider: 'fake-a', model_id: 'a1', tier: 'fast', attempt: 0, status: 'error', fallback_reason: 'rate_limit' },
    { provider: 'fake-b', model_id: 'b1', tier: 'fast', attempt: 1, status: 'done', fallback_reason: null },
  ]);
  expect(task.modelUsage).toEqual({
    providerId: 'fake-b',
    modelId: 'b1',
    tier: 'fast',
    crossTier: false,
    fallbacks: [{ providerId: 'fake-a', modelId: 'a1', reason: 'rate_limit' }],
  });
  expect(application.store.liveCalls()).toBe(2);
  expect(chatArtifact(task).content).toContain('模型：b1');
});

test('a 400 refusing the model falls back to the next candidate', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  a.appendResponses([httpFailure(400, "The 'a1' model is not supported when using Codex with a ChatGPT account.")]);
  b.appendResponses([reply('来自 b 的回复')]);
  const application = await open([a.provider, b.provider]);
  const task = await run(application);
  expect(task.status).toBe('succeeded');
  expect(calls(application).map((row) => [row.provider, row.status, row.fallback_reason])).toEqual([
    ['fake-a', 'error', 'model_unavailable'],
    ['fake-b', 'done', null],
  ]);
});

test('a provider that announces start before its request still falls back when rejected', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  b.appendResponses([reply('b 接手')]);
  const announcing: Provider = {
    ...a.provider,
    streamSimple: (_model, _context, options) => {
      const stream = createAssistantMessageEventStream();
      const partial = fauxAssistantMessage([]);
      void (async () => {
        stream.push({ type: 'start', partial });
        await options?.fetch?.(`${baseUrl}/429`);
        const error = { ...partial, stopReason: 'error' as const, errorMessage: 'rate limited' };
        stream.push({ type: 'error', reason: 'error', error });
        stream.end(error);
      })();
      return stream;
    },
  };
  const application = await open([announcing, b.provider]);
  const task = await run(application);
  expect(task.status).toBe('succeeded');
  expect(task.response).toContain('b 接手');
  expect(calls(application).map((row) => [row.provider, row.status, row.fallback_reason])).toEqual([
    ['fake-a', 'error', 'rate_limit'],
    ['fake-b', 'done', null],
  ]);
});

test('failure after the stream started does not switch models', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  a.appendResponses([fauxAssistantMessage(fauxText('部分回复'), { stopReason: 'error', errorMessage: 'Connection error.' })]);
  b.appendResponses([reply('不应出现')]);
  const application = await open([a.provider, b.provider]);
  const task = await run(application);
  expect(task.status).toBe('failed');
  expect(b.state.callCount).toBe(0);
  expect(calls(application)).toEqual([
    { provider: 'fake-a', model_id: 'a1', tier: 'fast', attempt: 0, status: 'error', fallback_reason: null },
  ]);
});

test('auth failure marks the provider needs_reauth', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  a.appendResponses([httpFailure(401)]);
  b.appendResponses([reply('已由 b 完成')]);
  const application = await open([a.provider, b.provider]);
  const task = await run(application);
  expect(task.status).toBe('succeeded');
  expect(application.health.needsReauth('fake-a')).toBe(true);
  expect(application.health.needsReauth('fake-b')).toBe(false);
  expect(calls(application).map((row) => row.fallback_reason)).toEqual(['auth', null]);
});

test('budget exhaustion stops fallback', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  a.appendResponses([httpFailure(429)]);
  b.appendResponses([reply('不应出现')]);
  const application = await open([a.provider, b.provider]);
  updateBudgetSettings(application.store, { dailyLiveRequests: 1, perTaskRequests: 12 });
  const task = await run(application);
  expect(task.status).toBe('failed');
  expect(task.error).toBe('已达到今日 1 次真实模型请求上限（北京时间）');
  expect(b.state.callCount).toBe(0);
  expect(calls(application)).toHaveLength(1);
});

test('disconnected provider is skipped without a reservation', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  b.appendResponses([reply('b 完成')]);
  const hooks: TestHooks = { afterConversation: () => app?.health.markNeedsReauth('fake-a', new Date()) };
  const application = await open([a.provider, b.provider], hooks);
  const task = await run(application);
  expect(task.status).toBe('succeeded');
  expect(task.modelRoute?.candidates[0].providerId).toBe('fake-a');
  expect(a.state.callCount).toBe(0);
  expect(calls(application)).toEqual([
    { provider: 'fake-b', model_id: 'b1', tier: 'fast', attempt: 1, status: 'done', fallback_reason: null },
  ]);
  expect(task.modelUsage?.fallbacks).toEqual([{ providerId: 'fake-a', modelId: 'a1', reason: 'auth' }]);
});

test('missing catalog model is skipped without a reservation', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  b.appendResponses([reply('b 完成')]);
  let hidden = false;
  const vanishing: Provider = { ...a.provider, getModels: () => (hidden ? [] : a.provider.getModels()) };
  const application = await open([vanishing, b.provider], { afterConversation: () => { hidden = true; } });
  const task = await run(application);
  expect(task.status).toBe('succeeded');
  expect(calls(application)).toEqual([
    { provider: 'fake-b', model_id: 'b1', tier: 'fast', attempt: 1, status: 'done', fallback_reason: null },
  ]);
  expect(task.modelUsage?.fallbacks).toEqual([{ providerId: 'fake-a', modelId: 'a1', reason: 'model_unavailable' }]);
});

test('token expiry between turns falls back on the next request', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  let expired = false;
  const expiring: Provider = {
    ...a.provider,
    auth: {
      apiKey: {
        name: 'expiring',
        resolve: async () => {
          if (expired) throw new ModelsError('oauth', 'token expired');
          return { auth: {} };
        },
      },
    },
  };
  a.appendResponses([
    () => {
      expired = true;
      return fauxAssistantMessage(fauxToolCall('library_search', { query: '资料' }), { stopReason: 'toolUse' });
    },
  ]);
  b.appendResponses([reply('第二轮由 b 完成')]);
  const application = await open([expiring, b.provider]);
  const task = await run(application);
  expect(task.status).toBe('succeeded');
  expect(task.response).toContain('第二轮由 b 完成');
  expect(calls(application)).toEqual([
    { provider: 'fake-a', model_id: 'a1', tier: 'fast', attempt: 0, status: 'done', fallback_reason: null },
    { provider: 'fake-a', model_id: 'a1', tier: 'fast', attempt: 0, status: 'error', fallback_reason: 'auth' },
    { provider: 'fake-b', model_id: 'b1', tier: 'fast', attempt: 1, status: 'done', fallback_reason: null },
  ]);
  expect(application.health.needsReauth('fake-a')).toBe(true);
});

test('an oauth refresh that fails on the network falls back without needs_reauth', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  let offlineNow = false;
  const offline: Provider = {
    ...a.provider,
    auth: {
      apiKey: {
        name: 'offline',
        resolve: async () => {
          if (!offlineNow) return { auth: {} };
          throw new ModelsError('oauth', 'OAuth refresh failed', { cause: new TypeError('fetch failed', { cause: reset }) });
        },
      },
    },
  };
  b.appendResponses([reply('由 b 完成')]);
  const application = await open([offline, b.provider], { afterConversation: () => { offlineNow = true; } });
  const task = await run(application);
  expect(task.status).toBe('succeeded');
  expect(task.modelUsage?.fallbacks).toEqual([{ providerId: 'fake-a', modelId: 'a1', reason: 'network' }]);
  expect(application.health.needsReauth('fake-a')).toBe(false);
});

test('all candidates failing ends with a readable error', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  a.appendResponses([httpFailure(503)]);
  b.appendResponses([httpFailure(503)]);
  const application = await open([a.provider, b.provider]);
  const task = await run(application);
  expect(task.status).toBe('failed');
  expect(task.error).toBe(ALL_FAILED);
  expect(calls(application).map((row) => [row.status, row.fallback_reason])).toEqual([
    ['error', 'server_error'],
    ['error', 'server_error'],
  ]);
});

test('legacy direct provider calls are still reserved', async () => {
  const legacy = fake('fake-l', 'l1', 3);
  legacy.appendResponses([reply('旧任务回复')]);
  let configured = false;
  // Unconfigured at startup keeps the router catalog empty, so the task is admitted on the legacy path.
  const gated: Provider = {
    ...legacy.provider,
    auth: { apiKey: { name: 'gated', resolve: async () => (configured ? { auth: {} } : undefined) } },
  };
  const application = app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testSimulation: true,
    testProviders: [gated],
  });
  configured = true;
  application.store.put('settings', 'model', { mode: 'chatgpt', providerId: 'fake-l', modelId: 'l1' });
  const task = await run(application);
  expect(task.modelRoute).toBeUndefined();
  expect(task.status).toBe('succeeded');
  expect(calls(application)).toEqual([
    { provider: 'fake-l', model_id: null, tier: null, attempt: null, status: 'done', fallback_reason: null },
  ]);
  expect(application.store.liveCalls()).toBe(1);
});

test('a deprecated legacy selection is ignored and the task runs in simulation', async () => {
  const legacy = fake('fake-l', 'l1', 3);
  legacy.appendResponses([reply('不应出现')]);
  let configured = false;
  const gated: Provider = {
    ...legacy.provider,
    auth: { apiKey: { name: 'gated', resolve: async () => (configured ? { auth: {} } : undefined) } },
  };
  const application = app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testSimulation: true,
    testProviders: [gated],
  });
  configured = true;
  application.store.put('settings', 'model', { mode: 'chatgpt', providerId: 'fake-l', modelId: 'l1', deprecated: true });
  const task = await run(application);
  expect(task.modelRoute).toBeUndefined();
  expect(task.model).toMatchObject({ mode: 'simulation', providerId: 'faux' });
  expect(legacy.state.callCount).toBe(0);
  expect(application.store.liveCalls()).toBe(0);
  expect(application.metrics().provider).toBe('faux');
});

test('a free gateway error header from the user\'s own provider does not change how its failure is read', async () => {
  const a = fake('fake-a', 'a1', 3);
  const b = fake('fake-b', 'b1', 5);
  a.appendResponses([httpFailure(429, undefined, 'invalid_token'), reply('来自 a 的回复')]);
  b.appendResponses([httpFailure(500, undefined, 'user_quota_exhausted')]);
  const application = await open([a.provider, b.provider]);
  const failed = await run(application);
  expect(failed.status).toBe('failed');
  expect(failed.error).toBe(ALL_FAILED);
  expect(calls(application).map((row) => [row.provider, row.status, row.fallback_reason])).toEqual([
    ['fake-a', 'error', 'rate_limit'],
    ['fake-b', 'error', 'server_error'],
  ]);
  // Neither provider is marked for reauth nor skipped for the day, so the next message reaches them again.
  const next = await run(application);
  expect(next.status).toBe('succeeded');
  expect(calls(application)).toHaveLength(3);
});
