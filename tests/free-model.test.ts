import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain.js';
import { createGatewayServer, UPSTREAM_MODEL } from '../src/gateway/server.js';
import { GatewayStore } from '../src/gateway/store.js';
import { HEALTH_WINDOW_MS } from '../src/models/routing/policy.js';
import { ALL_CANDIDATES_FAILED_MESSAGE, FREE_PAUSED_MESSAGE, FREE_QUOTA_MESSAGE } from '../src/runtime/budget.js';
import { sseEvent, startFakeAnthropic, type FakeAnthropic } from './fixtures/fake-anthropic.js';

const UPSTREAM_KEY = 'sk-upstream-TEST';
const WAIT_MS = 10_000;
const FREE = 'dailybot-free';
const INVITE_INVALID = '邀请码无效或已使用';
const USAGE_UNAVAILABLE = '暂时无法读取免费额度';
const NOT_OPEN = '免费模型暂未开放';
const REPLY = '免费模型的回复';
const MESSAGES_PATH = '/v1/messages';
// A complete Anthropic text stream, so Pi's adapter assembles a real reply rather than only counting usage.
const REPLY_EVENTS = [
  sseEvent('message_start', {
    message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model: UPSTREAM_MODEL, usage: { input_tokens: 5 } },
  }),
  sseEvent('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
  sseEvent('content_block_delta', { index: 0, delta: { type: 'text_delta', text: REPLY } }),
  sseEvent('content_block_stop', { index: 0 }),
  sseEvent('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }),
  sseEvent('message_stop', {}),
];

let dir: string;
let store: GatewayStore;
let fake: FakeAnthropic;
let gateway: FastifyInstance | undefined;
let gatewayUrl: string;
let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
let sequence = 0;
let gatewayMessages = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-free-'));
  store = new GatewayStore(join(dir, 'gateway.sqlite'));
  fake = await startFakeAnthropic();
  gateway = createGatewayServer({ store, upstreamUrl: fake.url, upstreamKey: UPSTREAM_KEY });
  gatewayMessages = 0;
  gateway.addHook('onRequest', async request => {
    if (request.url.startsWith(MESSAGES_PATH)) gatewayMessages += 1;
  });
  await gateway.listen({ port: 0, host: '127.0.0.1' });
  gatewayUrl = `http://127.0.0.1:${(gateway.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await server?.close();
  await app?.close();
  await gateway?.close();
  server = undefined;
  app = undefined;
  gateway = undefined;
  await fake.close();
  store.close();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

// null opens a host with no gateway option, so only the environment can configure one.
async function open(freeGatewayUrl: string | null = gatewayUrl): Promise<Application> {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, freeGatewayUrl: freeGatewayUrl ?? undefined });
  server = await createHttpServer(app);
  return app;
}

function redeem(code: string) {
  return server!.inject({ method: 'POST', url: '/api/models/free/redeem', payload: { code } });
}

async function storedToken(): Promise<string> {
  const credentials: Record<string, { type: string; key?: string }> = JSON.parse(
    await readFile(join(dir, 'app', 'credentials.json'), 'utf8'),
  );
  const entry = credentials[FREE];
  expect(entry?.type).toBe('api_key');
  if (!entry?.key) throw new Error('free credential missing');
  return entry.key;
}

async function chat(application: Application): Promise<TaskRecord> {
  const main = application.bots.list().find(bot => bot.isMain) as BotDefinition;
  const task = application.tasks.send(main.botId, '你好', `free-${sequence++}`);
  await application.waitForTask(task.taskId, WAIT_MS);
  return application.tasks.get(task.taskId);
}

function freeCalls(application: Application) {
  return application.store.db.prepare('SELECT provider, model_id, status FROM calls WHERE provider = ?').all(FREE);
}

async function freeStatus() {
  return (await server!.inject('/api/models')).json().free;
}

test('redeem stores the token and routes chat through the gateway', async () => {
  const application = await open();
  const { code } = store.createInvite('Ann');
  const response = await redeem(code);
  expect(response.statusCode).toBe(200);
  expect(response.json().free).toEqual({ available: true, status: 'connected' });
  fake.script({ kind: 'sse', events: REPLY_EVENTS });
  const task = await chat(application);
  expect(task.status).toBe('succeeded');
  expect(task.response).toContain(REPLY);
  expect(fake.requests).toHaveLength(1);
  expect(fake.requests[0]?.body.model).toBe(UPSTREAM_MODEL);
  expect(freeCalls(application)).toEqual([{ provider: FREE, model_id: FREE, status: 'done' }]);
  const usage = await server!.inject('/api/models/free/usage');
  expect(usage.json()).toEqual({ available: true, used: 1, limit: 100, service: 'ok' });
});

test('device token never appears in host responses', async () => {
  await open();
  const { code } = store.createInvite('Ann');
  const redeemed = await redeem(code);
  const token = await storedToken();
  expect(token.length).toBeGreaterThan(0);
  const reused = await redeem(code);
  expect(reused.statusCode).toBe(400);
  const status = await server!.inject('/api/models');
  const usage = await server!.inject('/api/models/free/usage');
  for (const body of [redeemed.body, reused.body, status.body, usage.body]) expect(body).not.toContain(token);
});

test('invalid invite returns readable error', async () => {
  await open();
  const response = await redeem('not-a-real-code');
  expect(response.statusCode).toBe(400);
  expect(response.json()).toEqual({ error: INVITE_INVALID });
  expect(await freeStatus()).toEqual({ available: true, status: 'disconnected' });
});

test('usage reports unavailable when the gateway is down', async () => {
  await open();
  const { code } = store.createInvite('Ann');
  expect((await redeem(code)).statusCode).toBe(200);
  await gateway!.close();
  gateway = undefined;
  const usage = await server!.inject('/api/models/free/usage');
  expect(usage.statusCode).toBe(200);
  expect(usage.json()).toEqual({ available: false, message: USAGE_UNAVAILABLE });
  expect(await freeStatus()).toEqual({ available: true, status: 'connected' });
});

test('redeem reports a readable error when the gateway is down', async () => {
  await open();
  const { code } = store.createInvite('Ann');
  await gateway!.close();
  gateway = undefined;
  const response = await redeem(code);
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({ error: '暂时无法连接免费模型服务，请稍后重试' });
});

test('revoked device shows needs_reauth', async () => {
  const application = await open();
  const { code } = store.createInvite('Ann');
  expect((await redeem(code)).statusCode).toBe(200);
  const auth = store.authenticate(await storedToken());
  if (!auth || auth === 'revoked') throw new Error('device not enrolled');
  store.revokeDevice(auth.deviceId);
  await chat(application);
  expect(fake.requests).toHaveLength(0);
  expect(await freeStatus()).toEqual({ available: true, status: 'needs_reauth' });
});

test('disconnect removes the credential and revokes the device', async () => {
  await open();
  const { code } = store.createInvite('Ann');
  expect((await redeem(code)).statusCode).toBe(200);
  const token = await storedToken();
  const response = await server!.inject({ method: 'DELETE', url: '/api/models/free' });
  expect(response.statusCode).toBe(200);
  expect(response.json().free).toEqual({ available: true, status: 'disconnected' });
  expect(store.authenticate(token)).toBe('revoked');
  const credentials = JSON.parse(await readFile(join(dir, 'app', 'credentials.json'), 'utf8'));
  expect(credentials[FREE]).toBeUndefined();
});

test('disconnect still removes the credential when the gateway is down', async () => {
  await open();
  const { code } = store.createInvite('Ann');
  expect((await redeem(code)).statusCode).toBe(200);
  await gateway!.close();
  gateway = undefined;
  const response = await server!.inject({ method: 'DELETE', url: '/api/models/free' });
  expect(response.statusCode).toBe(200);
  expect(response.json().free).toEqual({ available: true, status: 'disconnected' });
});

test('free model is unavailable without a gateway url', async () => {
  vi.stubEnv('DAILYBOT_FREE_GATEWAY_URL', '');
  await open(null);
  expect(await freeStatus()).toEqual({ available: false, status: 'disconnected' });
  const responses = [
    await redeem('anything'),
    await server!.inject('/api/models/free/usage'),
    await server!.inject({ method: 'DELETE', url: '/api/models/free' }),
  ];
  for (const response of responses) {
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: NOT_OPEN });
  }
});

test('a gateway url that is not https is treated as not configured', async () => {
  await open('http://gateway.example.test');
  expect(await freeStatus()).toEqual({ available: false, status: 'disconnected' });
});

test('dailybot-free is not listed among user connections', async () => {
  await open();
  const { code } = store.createInvite('Ann');
  expect((await redeem(code)).statusCode).toBe(200);
  const connections: { providerId: string }[] = (await server!.inject('/api/models')).json().connections;
  expect(connections.map(connection => connection.providerId)).not.toContain(FREE);
  const generic = await server!.inject({ method: 'DELETE', url: `/api/models/connections/${FREE}` });
  expect(generic.statusCode).toBe(404);
});

async function connectedApp(): Promise<Application> {
  const application = await open();
  const { code } = store.createInvite('Ann');
  expect((await redeem(code)).statusCode).toBe(200);
  return application;
}

function freeAttempts(application: Application) {
  return application.store.db.prepare('SELECT status, fallback_reason FROM calls WHERE provider = ? ORDER BY rowid').all(FREE);
}

test('quota exhausted shows the free quota message and skips further attempts today', async () => {
  const application = await connectedApp();
  store.updateSettings({ perUserDaily: 0 });
  const first = await chat(application);
  expect(first.status).toBe('failed');
  expect(first.error).toBe(FREE_QUOTA_MESSAGE);
  expect(gatewayMessages).toBe(1);
  const second = await chat(application);
  expect(second.status).toBe('failed');
  expect(second.error).toBe(FREE_QUOTA_MESSAGE);
  expect(gatewayMessages).toBe(1);
  expect(fake.requests).toHaveLength(0);
  expect(freeAttempts(application)).toEqual([{ status: 'error', fallback_reason: 'free_quota' }]);
  expect(await freeStatus()).toEqual({ available: true, status: 'connected' });
});

test('paused service shows the paused message', async () => {
  const application = await connectedApp();
  store.updateSettings({ paused: true });
  const task = await chat(application);
  expect(task.status).toBe('failed');
  expect(task.error).toBe(FREE_PAUSED_MESSAGE);
  expect(freeAttempts(application)).toEqual([{ status: 'error', fallback_reason: 'free_quota' }]);
});

test('a paused service is retried after the health window, not skipped for the day', async () => {
  const application = await connectedApp();
  store.updateSettings({ paused: true });
  expect((await chat(application)).error).toBe(FREE_PAUSED_MESSAGE);
  expect(gatewayMessages).toBe(1);
  const skipped = await chat(application);
  expect(skipped.error).toBe(FREE_PAUSED_MESSAGE);
  expect(gatewayMessages).toBe(1);
  expect(freeAttempts(application)).toHaveLength(1);
  const key = `${FREE}/${FREE}`;
  const record = application.store.get<{ lastFailureAt: string }>('model-health', key);
  if (!record) throw new Error('free health record missing');
  const earlier = new Date(Date.now() - HEALTH_WINDOW_MS - 1000).toISOString();
  application.store.put('model-health', key, { ...record, lastFailureAt: earlier });
  store.updateSettings({ paused: false });
  fake.script({ kind: 'sse', events: REPLY_EVENTS });
  const resumed = await chat(application);
  expect(resumed.status).toBe('succeeded');
  expect(gatewayMessages).toBe(2);
});

test('concurrency limit falls back like a rate limit', async () => {
  const application = await connectedApp();
  store.updateSettings({ perUserConcurrency: 0 });
  const task = await chat(application);
  expect(task.status).toBe('failed');
  expect(task.error).toBe(ALL_CANDIDATES_FAILED_MESSAGE);
  expect(freeAttempts(application)).toEqual([{ status: 'error', fallback_reason: 'rate_limit' }]);
  expect(await freeStatus()).toEqual({ available: true, status: 'connected' });
});

test('unreachable gateway falls back as network, not auth', async () => {
  const application = await connectedApp();
  await gateway!.close();
  gateway = undefined;
  const task = await chat(application);
  expect(task.status).toBe('failed');
  expect(task.error).toBe(ALL_CANDIDATES_FAILED_MESSAGE);
  expect(freeAttempts(application)).toEqual([{ status: 'error', fallback_reason: 'network' }]);
  expect(await freeStatus()).toEqual({ available: true, status: 'connected' });
});

const ROUTINE_PROMPT = '每天上午9点帮我准备会议';
const ROUTINE_ARGS = {
  action: 'create',
  name: '会议准备',
  prompt: '准备今天的会议',
  schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [0, 1, 2, 3, 4, 5, 6], times: ['09:00'] },
  instruction: ROUTINE_PROMPT,
};
const ROUTINE_TOOL_EVENTS = [
  sseEvent('message_start', {
    message: { id: 'msg_2', type: 'message', role: 'assistant', content: [], model: UPSTREAM_MODEL, usage: { input_tokens: 5 } },
  }),
  sseEvent('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'manage_routine', input: {} } }),
  sseEvent('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(ROUTINE_ARGS) } }),
  sseEvent('content_block_stop', { index: 0 }),
  sseEvent('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 3 } }),
  sseEvent('message_stop', {}),
];

test('saved plan operations are not reapplied when the reply fails on free quota', async () => {
  const application = await connectedApp();
  // The tool call uses the only request left today, so the reply after it hits the quota.
  store.updateSettings({ perUserDaily: 1 });
  fake.script({ kind: 'sse', events: ROUTINE_TOOL_EVENTS });
  const main = application.bots.list().find(bot => bot.isMain) as BotDefinition;
  const sent = application.tasks.send(main.botId, ROUTINE_PROMPT, 'free-routine');
  await application.waitForTask(sent.taskId, WAIT_MS);
  const source = application.tasks.get(sent.taskId);
  expect(source.status).toBe('failed');
  expect(source.error).toBe(FREE_QUOTA_MESSAGE);
  expect(source.routineResult?.routineId).toBeTruthy();
  const routinesBefore = application.workspace.details(main.botId).routines;
  expect(routinesBefore).toHaveLength(1);
  const messagesBefore = gatewayMessages;
  const callsBefore = freeAttempts(application);

  const retry = application.tasks.retryReply(source.taskId, 'free-routine-reply');
  await application.waitForTask(retry.taskId, WAIT_MS);
  expect(application.tasks.get(retry.taskId).status).toBe('failed');
  expect(application.tasks.get(retry.taskId).error).toBe(FREE_QUOTA_MESSAGE);
  expect(application.workspace.details(main.botId).routines).toEqual(routinesBefore);
  expect(application.tasks.get(source.taskId).replyStatus).toBe('failed');
  expect(gatewayMessages).toBe(messagesBefore);
  expect(freeAttempts(application)).toEqual(callsBefore);
  expect(fake.requests).toHaveLength(1);
});
