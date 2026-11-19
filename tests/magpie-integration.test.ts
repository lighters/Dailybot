import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';

const KEY = 'synthetic-magpie-integration-key';
const MODEL = 'synthetic/chat';
const REPLY = '合成资料已核对';
const WAIT_MS = 10_000;
const CONNECT = '/api/models/magpie';
const REFRESH = `${CONNECT}/refresh`;
const DISCONNECT = '/api/models/connections/magpie';
const PREFERENCE = '/api/models/preference';

type RequestRecord = { path: string; auth?: string; body: Record<string, unknown> };
type Gate = { arrived: Promise<void>; release: () => void };
type Gateway = {
  url: string;
  requests: RequestRecord[];
  hello: unknown;
  catalog: unknown;
  status: number;
  malformed: boolean;
  tools: boolean;
  failedModel?: string;
  gate?: { path: string; entered: () => void; wait: Promise<void> };
};

let dir: string;
let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
const gateways: Server[] = [];
const gates: Gate[] = [];
let sequence = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-magpie-integration-'));
});

afterEach(async () => {
  for (const gate of gates.splice(0)) gate.release();
  await server?.close();
  await app?.close();
  server = undefined;
  app = undefined;
  for (const gateway of gateways.splice(0)) {
    if (!gateway.listening) continue;
    gateway.closeAllConnections();
    await new Promise<void>((resolve, reject) => gateway.close(error => error ? reject(error) : resolve()));
  }
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function pause(gateway: Gateway, path: string): Gate {
  let entered!: () => void;
  let release!: () => void;
  const arrived = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  gateway.gate = { path, entered, wait };
  const gate = { arrived, release };
  gates.push(gate);
  return gate;
}

function stream(response: ServerResponse, delta: Record<string, unknown>, finish: string) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const chunk of [
    { choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: finish }] },
  ]) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  response.end('data: [DONE]\n\n');
}

async function fake(model = MODEL): Promise<Gateway> {
  const gateway: Gateway = {
    url: '', requests: [], hello: { name: 'magpie' }, catalog: { data: [{ id: model }] },
    status: 200, malformed: false, tools: false,
  };
  const listener = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += String(chunk);
    const body: Record<string, unknown> = text ? JSON.parse(text) : {};
    const path = request.url ?? '';
    gateway.requests.push({ path, auth: request.headers.authorization, body });
    const gate = gateway.gate;
    if (gate?.path === path) {
      gateway.gate = undefined;
      gate.entered();
      await gate.wait;
    }
    if (path === '/v1/chat/completions') {
      if (gateway.failedModel === body.model) {
        response.writeHead(503, { 'content-type': 'application/json' });
        response.end('{"error":{"message":"synthetic model unavailable"}}');
        return;
      }
      const messages = body.messages as { role: string }[];
      if (gateway.tools && !messages.some(message => message.role === 'tool')) {
        stream(response, { tool_calls: [{ index: 0, id: 'synthetic_lookup', type: 'function',
          function: { name: 'library_search', arguments: '{"query":"合成资料"}' } }] }, 'tool_calls');
      } else stream(response, { content: REPLY }, 'stop');
      return;
    }
    response.writeHead(gateway.status, { 'content-type': 'application/json' });
    const payload = path === '/api/hello' ? gateway.hello : gateway.catalog;
    response.end(gateway.malformed ? '{synthetic-invalid-json' : JSON.stringify(payload));
  });
  gateways.push(listener);
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  gateway.url = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/v1`;
  return gateway;
}

async function open() {
  app = await openApplication({ dataDir: dir, delayMs: 1 });
  server = await createHttpServer(app);
  return app;
}

function connect(gateway: Gateway, key = KEY) {
  return server!.inject({ method: 'POST', url: CONNECT, payload: { baseUrl: gateway.url, key } });
}

async function status() {
  return (await server!.inject('/api/models')).json();
}

async function sendUnconfiguredChat(application: Application) {
  const main = application.bots.list().find(bot => bot.isMain)!;
  return server!.inject({
    method: 'POST',
    url: `/api/bots/${main.botId}/messages`,
    payload: { content: '检索合成资料并回答', requestId: `magpie-${sequence++}` },
  });
}

async function chat(application: Application) {
  const main = application.bots.list().find(bot => bot.isMain)!;
  const sent = await server!.inject({ method: 'POST', url: `/api/bots/${main.botId}/messages`,
    payload: { content: '检索合成资料并回答', requestId: `magpie-${sequence++}` } });
  expect(sent.statusCode).toBe(202);
  const taskId = sent.json().taskId as string;
  await application.waitForTask(taskId, WAIT_MS);
  return application.tasks.get(taskId);
}

function calls(application: Application) {
  return application.store.db.prepare('SELECT provider, model_id, status FROM calls ORDER BY rowid').all();
}

function setDefaultModel(model: { providerId: string; modelId: string } | null) {
  return server!.inject({ method: 'PUT', url: PREFERENCE, payload: { model } });
}

test('a saved default controls actual requests, persists across restart and never substitutes another model', async () => {
  const selected = { providerId: 'magpie', modelId: 'synthetic/strong' };
  const gateway = await fake();
  const ordinary = { id: MODEL, pricing: { completion: '0.000005' } };
  gateway.catalog = { data: [ordinary, { id: selected.modelId }, { id: 'synthetic/embedding' }] };
  const application = await open();
  expect((await connect(gateway)).statusCode).toBe(200);
  expect((await status()).routing.fast.modelId).toBe(MODEL);
  expect((await status()).modelChoices).toEqual(expect.arrayContaining([
    expect.objectContaining(selected), expect.objectContaining({ providerId: 'magpie', modelId: MODEL }),
  ]));
  expect((await status()).modelChoices).not.toContainEqual(expect.objectContaining({ modelId: 'synthetic/embedding' }));
  expect((await setDefaultModel(selected)).statusCode).toBe(200);
  expect((await setDefaultModel({ ...selected, modelId: 'synthetic/embedding' })).statusCode).toBe(409);
  expect(await status()).toMatchObject({ modelPreference: selected, liveUsed: 0 });

  const first = await chat(application);
  expect(first.modelRoute?.candidates).toEqual([expect.objectContaining(selected)]);
  expect(first.modelUsage).toMatchObject(selected);
  expect(gateway.requests.filter(request => request.path === '/v1/chat/completions').map(request => request.body.model))
    .toEqual([selected.modelId]);

  await server!.close();
  server = undefined;
  await application.close();
  app = undefined;
  const reopened = await open();
  expect(await status()).toMatchObject({ modelPreference: selected });
  gateway.failedModel = selected.modelId;
  expect((await chat(reopened)).status).toBe('failed');
  expect(calls(reopened)).toEqual([
    expect.objectContaining({ model_id: selected.modelId, status: 'done' }),
    expect.objectContaining({ model_id: selected.modelId, status: 'error' }),
  ]);

  gateway.catalog = { data: [ordinary] };
  expect((await server!.inject({ method: 'POST', url: REFRESH })).statusCode).toBe(200);
  expect(await status()).toMatchObject({ modelPreference: selected, availability: { mode: 'unavailable', canRun: false } });
  const rejected = await sendUnconfiguredChat(reopened);
  expect(rejected.statusCode).toBe(409);
  expect(rejected.json().code).toBe('MODEL_UNAVAILABLE');
  expect(calls(reopened)).toHaveLength(2);

  expect((await setDefaultModel(null)).statusCode).toBe(200);
  expect(await status()).toMatchObject({ modelPreference: null, availability: { mode: 'live', canRun: true } });
  expect((await chat(reopened)).modelUsage).toMatchObject({ providerId: 'magpie', modelId: MODEL });
  expect(reopened.tasks.get(first.taskId).modelRoute).toEqual(first.modelRoute);
});

test('without an explicit connection ambient Magpie configuration never probes or routes', async () => {
  const gateway = await fake();
  vi.stubEnv('MAGPIE_BASE_URL', gateway.url);
  vi.stubEnv('MAGPIE_API_KEY', KEY);
  const application = await open();
  await server!.inject('/api/models');
  await server!.inject({ method: 'POST', url: REFRESH });
  expect((await status()).magpie.modelCount).toBe(0);
  expect(await application.models.credentials.read('magpie')).toBeUndefined();
  expect(application.models.router.connected()).toBe(false);
  const rejected = await sendUnconfiguredChat(application);
  expect(rejected.statusCode).toBe(409);
  expect(rejected.json()).toMatchObject({ code: 'MODEL_NOT_CONNECTED', error: expect.any(String) });
  expect(gateway.requests).toEqual([]);
  expect(application.store.liveCalls()).toBe(0);
});

test('connect is catalog-only, persists its own configuration and exposes a route without spending budget', async () => {
  const gateway = await fake();
  const application = await open();
  const before = await status();
  const connected = await connect(gateway);
  expect(connected.statusCode).toBe(200);
  expect(connected.json().magpie).toMatchObject({ baseUrl: gateway.url, modelCount: 1 });
  expect(connected.json().connections).toContainEqual(expect.objectContaining({ providerId: 'magpie', status: 'connected' }));
  expect(connected.json().routing.fast).toMatchObject({ providerId: 'magpie', modelId: MODEL });
  expect(await application.models.credentials.read('magpie')).toEqual({
    type: 'api_key', key: KEY, env: { MAGPIE_BASE_URL: gateway.url },
  });
  expect(gateway.requests.some(request => request.path === '/api/hello')).toBe(true);
  expect(gateway.requests.some(request => request.path === '/v1/models')).toBe(true);
  expect(gateway.requests.every(request => ['/api/hello', '/v1/models'].includes(request.path))).toBe(true);
  expect(gateway.requests.every(request => request.auth === `Bearer ${KEY}`)).toBe(true);
  expect(calls(application)).toEqual([]);
  expect((await status()).budget).toEqual(before.budget);
});

for (const failure of ['impersonator', '401', 'bad-json', 'empty-catalog'] as const) {
  test(`${failure} rejects catalog-only connect and preserves the previous connection`, async () => {
    const old = await fake();
    const candidate = await fake('synthetic/rejected');
    const application = await open();
    expect((await connect(old)).statusCode).toBe(200);
    const previous = await status();
    const credential = await application.models.credentials.read('magpie');
    if (failure === 'impersonator') candidate.hello = { name: 'synthetic-other-service' };
    if (failure === '401') candidate.status = 401;
    if (failure === 'bad-json') candidate.malformed = true;
    if (failure === 'empty-catalog') candidate.catalog = { data: [] };
    const rejected = await connect(candidate, 'synthetic-rejected-key');
    expect(rejected.statusCode).toBeGreaterThanOrEqual(400);
    expect(rejected.body).toMatch(/[\u4e00-\u9fff]/u);
    expect(rejected.body).not.toContain('synthetic-rejected-key');
    expect(await application.models.credentials.read('magpie')).toEqual(credential);
    expect((await status()).routing).toEqual(previous.routing);
    expect((await status()).magpie).toEqual(previous.magpie);
    expect(application.store.liveCalls()).toBe(0);
  });
}

test('remote callers and non-loopback endpoints are rejected before gateway access', async () => {
  const gateway = await fake();
  await open();
  for (const url of [CONNECT, REFRESH]) {
    const response = await server!.inject({ method: 'POST', url, remoteAddress: '192.0.2.1',
      ...(url === CONNECT ? { payload: { baseUrl: gateway.url, key: KEY } } : {}) });
    expect(response.statusCode).toBe(403);
  }
  const external = await server!.inject({ method: 'POST', url: CONNECT,
    payload: { baseUrl: 'http://synthetic.example.test/v1', key: KEY } });
  expect(external.statusCode).toBeGreaterThanOrEqual(400);
  expect(gateway.requests).toEqual([]);
});

test('real Pi SSE text and read-only tool roundtrip reserve exactly two requests and redact the key', async () => {
  const gateway = await fake();
  gateway.tools = true;
  const application = await open();
  const main = application.bots.list().find(bot => bot.isMain)!;
  application.workspace.addLibrary(main.botId, {
    title: '合成资料', content: '合成资料验收标记 synthetic-evidence', requestId: 'synthetic-library',
  });
  const before = await status();
  expect((await connect(gateway)).statusCode).toBe(200);
  const task = await chat(application);
  expect(task.status).toBe('succeeded');
  expect(task.response).toContain(REPLY);
  const completions = gateway.requests.filter(request => request.path === '/v1/chat/completions');
  expect(completions).toHaveLength(2);
  expect(completions.every(request => request.body.model === MODEL)).toBe(true);
  const second = completions[1]!.body.messages as { role: string; content: string; tool_call_id?: string }[];
  expect(second).toContainEqual(expect.objectContaining({ role: 'tool', tool_call_id: 'synthetic_lookup' }));
  expect(second.find(message => message.role === 'tool')?.content).toContain('synthetic-evidence');
  expect(calls(application)).toEqual(Array.from({ length: 2 }, () => ({ provider: 'magpie', model_id: MODEL, status: 'done' })));
  expect(application.store.liveCalls()).toBe(2);
  const view = await status();
  expect(view.budget).toEqual(before.budget);
  const publicData = JSON.stringify({ view, task, events: application.store.eventsAfter(0), chat: application.store.chat(main.botId) });
  expect(publicData).not.toContain(KEY);
  const otherConnections = view.connections.filter((connection: { providerId: string }) => connection.providerId !== 'magpie');
  const disconnected = await server!.inject({ method: 'DELETE', url: DISCONNECT });
  expect(disconnected.statusCode).toBe(200);
  expect(disconnected.json().connections.filter((connection: { providerId: string }) => connection.providerId !== 'magpie'))
    .toEqual(otherConnections);
  const requestCount = gateway.requests.length;
  const rejected = await sendUnconfiguredChat(application);
  expect(rejected.statusCode).toBe(409);
  expect(rejected.json()).toMatchObject({ code: 'MODEL_NOT_CONNECTED', error: expect.any(String) });
  expect(gateway.requests).toHaveLength(requestCount);
  expect(application.store.liveCalls()).toBe(2);
  expect(await application.models.credentials.read('magpie')).toBeUndefined();
});

test('restart restores the same Dailybot credential and directory, and refresh errors remain visible', async () => {
  const gateway = await fake();
  await open();
  const before = await status();
  expect((await connect(gateway)).statusCode).toBe(200);
  await server!.close();
  server = undefined;
  await app!.close();
  app = undefined;
  const application = await open();
  expect((await status()).magpie).toMatchObject({ baseUrl: gateway.url, modelCount: 1 });
  expect((await status()).routing.fast).toMatchObject({ providerId: 'magpie', modelId: MODEL });
  expect((await chat(application)).response).toContain(REPLY);
  gateway.status = 503;
  const refreshed = await server!.inject({ method: 'POST', url: REFRESH });
  expect(refreshed.statusCode).toBe(200);
  expect(refreshed.json().magpie.catalogError).toMatch(/[\u4e00-\u9fff]/u);
  expect((await status()).magpie.catalogError).toBe(refreshed.json().magpie.catalogError);
  expect((await status()).budget).toEqual(before.budget);
  gateway.status = 200;
  expect((await server!.inject({ method: 'POST', url: REFRESH })).json().magpie.catalogError).toBeUndefined();
});

test('catalog-only connect with an omitted key preserves and enforces the configured request budget', async () => {
  const gateway = await fake();
  const application = await open();
  const budget = { dailyLiveRequests: 0, perTaskRequests: 1 };
  expect((await server!.inject({ method: 'POST', url: '/api/models/budget', payload: budget })).statusCode).toBe(200);
  const connected = await server!.inject({ method: 'POST', url: CONNECT, payload: { baseUrl: gateway.url } });
  expect(connected.statusCode).toBe(200);
  expect(connected.json().budget).toEqual(budget);
  expect(gateway.requests.every(request => request.auth === 'Bearer magpie-dailybot')).toBe(true);
  const count = gateway.requests.length;
  const task = await chat(application);
  expect(task.status).toBe('failed');
  expect(task.error).toBe('真实模型请求已暂停，请调整每日预算');
  expect(gateway.requests).toHaveLength(count);
  expect(application.store.liveCalls()).toBe(0);
  expect((await status()).budget).toEqual(budget);
});

test('priced and unpriced Fable never replace a known economy model after catalog refresh', async () => {
  const gateway = await fake();
  gateway.catalog = { data: [
    { id: 'cursor/claude-fable-5-1@1m', pricing: { prompt: '0.000005', completion: '0.000025' } },
    { id: 'synthetic/cheap', pricing: { prompt: '0.0000001', completion: '0.0000005' } },
  ] };
  await open();
  const connected = await connect(gateway);
  expect(connected.statusCode).toBe(200);
  expect(connected.json().routing.economy.modelId).toBe('synthetic/cheap');
  expect(connected.json().routing.strong.modelId).toBe('cursor/claude-fable-5-1@1m');
  gateway.catalog = { data: [
    { id: 'cursor/claude-fable-5-1@1m', reasoning: true },
    { id: 'synthetic/cheap', pricing: { prompt: '0.0000001', completion: '0.0000005' } },
  ] };
  const refreshed = await server!.inject({ method: 'POST', url: REFRESH });
  expect(refreshed.json().routing.economy.modelId).toBe('synthetic/cheap');
  expect(refreshed.json().routing.strong.modelId).toBe('cursor/claude-fable-5-1@1m');
  gateway.catalog = { data: [{ id: 'partial/over-limit', pricing: { completion: '0.0001' } }] };
  const overLimit = await server!.inject({ method: 'POST', url: REFRESH });
  expect(Object.values(overLimit.json().routing).every(route => route === undefined || route === null)).toBe(true);
});

for (const pending of ['connect', 'refresh'] as const) {
  test(`a delayed old-port ${pending} cannot overwrite the newer credential or catalog`, async () => {
    const old = await fake('synthetic/old');
    const current = await fake('synthetic/current');
    const application = await open();
    expect((await connect(old, 'synthetic-old-key')).statusCode).toBe(200);
    const gate = pause(old, pending === 'connect' ? '/api/hello' : '/v1/models');
    const delayed = pending === 'connect'
      ? connect(old, 'synthetic-delayed-key')
      : server!.inject({ method: 'POST', url: REFRESH });
    const settled = Promise.resolve(delayed);
    await gate.arrived;
    try {
      expect((await connect(current, 'synthetic-current-key')).statusCode).toBe(200);
    } finally {
      gate.release();
    }
    await settled;
    expect(await application.models.credentials.read('magpie')).toEqual({ type: 'api_key', key: 'synthetic-current-key',
      env: { MAGPIE_BASE_URL: current.url } });
    expect((await status()).magpie).toMatchObject({ baseUrl: current.url, modelCount: 1 });
    expect((await status()).routing.fast).toMatchObject({ providerId: 'magpie', modelId: 'synthetic/current' });
    const oldCount = old.requests.length;
    expect((await chat(application)).response).toContain(REPLY);
    expect(old.requests).toHaveLength(oldCount);
    expect(current.requests.at(-1)).toMatchObject({ path: '/v1/chat/completions', auth: 'Bearer synthetic-current-key' });
  });
}
