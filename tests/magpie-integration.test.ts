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
const PRIVATE_ERROR = 'synthetic-private-gateway-diagnostic';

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
  failure?: { model: string; status: number };
  directoryFailure?: { path: string; status: number };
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

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function pause(gateway: Gateway, path: string): Gate {
  const entered = deferred();
  const released = deferred();
  gateway.gate = { path, entered: entered.resolve, wait: released.promise };
  const gate = { arrived: entered.promise, release: released.resolve };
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
      if (gateway.failure && gateway.failure.model === body.model) {
        response.writeHead(gateway.failure.status, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: PRIVATE_ERROR } }));
        return;
      }
      const messages = body.messages as { role: string }[];
      if (gateway.tools && !messages.some(message => message.role === 'tool')) {
        stream(response, { tool_calls: [{ index: 0, id: 'synthetic_lookup', type: 'function',
          function: { name: 'library_search', arguments: '{"query":"合成资料"}' } }] }, 'tool_calls');
      } else stream(response, { content: REPLY }, 'stop');
      return;
    }
    if (gateway.directoryFailure?.path === path) {
      response.writeHead(gateway.directoryFailure.status, { 'content-type': 'text/plain' });
      response.end(PRIVATE_ERROR);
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

async function expectRejectedWithoutWrites(application: Application, gateway: Gateway) {
  const counts = application.store.db.prepare(`
    SELECT (SELECT count(*) FROM records WHERE kind='task') AS tasks,
           (SELECT count(*) FROM messages) AS messages, (SELECT count(*) FROM requests) AS requests,
           (SELECT count(*) FROM outbox) AS outbox, (SELECT count(*) FROM calls) AS calls
  `);
  const before = counts.get();
  const requests = gateway.requests.length;
  const rejected = await sendUnconfiguredChat(application);
  expect(rejected.statusCode).toBe(409);
  expect(rejected.json().code).toBe('MODEL_UNAVAILABLE');
  expect(counts.get()).toEqual(before);
  expect(gateway.requests).toHaveLength(requests);
}

test.each([
  { name: 'empty', data: [] },
  { name: 'non-chat', data: [{ id: 'synthetic/no-tools', tool_call: false }] },
])('a successful $name directory blocks new chats and preserves the in-flight task', async ({ data }) => {
  const gateway = await fake();
  const application = await open();
  const selected = { providerId: 'magpie', modelId: MODEL };
  expect((await connect(gateway)).statusCode).toBe(200);
  expect((await setDefaultModel(selected)).statusCode).toBe(200);
  const gate = pause(gateway, '/v1/chat/completions');
  const sent = await sendUnconfiguredChat(application);
  expect(sent.statusCode).toBe(202);
  const taskId = sent.json().taskId as string;
  const route = application.tasks.get(taskId).modelRoute;
  expect(route?.candidates).toEqual([expect.objectContaining(selected)]);
  await gate.arrived;
  try {
    gateway.catalog = { data };
    const refreshed = await server!.inject({ method: 'POST', url: REFRESH });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json()).toMatchObject({
      magpie: { modelCount: 0 }, modelChoices: [], modelPreference: selected,
      availability: { mode: 'unavailable', canRun: false },
    });
    expect(refreshed.json().magpie.catalogError).toBeUndefined();
    await expectRejectedWithoutWrites(application, gateway);
  } finally {
    gate.release();
  }
  await application.waitForTask(taskId, WAIT_MS);
  expect(application.tasks.get(taskId)).toMatchObject({ status: 'succeeded', modelUsage: selected, modelRoute: route });
  expect(calls(application)).toHaveLength(1);
  gateway.catalog = { data: [{ id: MODEL }] };
  expect((await server!.inject({ method: 'POST', url: REFRESH })).json()).toMatchObject({
    modelPreference: selected, availability: { mode: 'live', canRun: true },
  });
});

test.each([401, 403])('a chat HTTP %i marks Magpie for reauthorization before accepting another task', async statusCode => {
  const gateway = await fake();
  const application = await open();
  const selected = { providerId: 'magpie', modelId: MODEL };
  expect((await connect(gateway)).statusCode).toBe(200);
  expect((await setDefaultModel(selected)).statusCode).toBe(200);
  gateway.failure = { model: MODEL, status: statusCode };
  const failed = await chat(application);
  expect(failed.status).toBe('failed');
  const ledger = application.store.db.prepare('SELECT model_id, status, fallback_reason FROM calls').all();
  expect(ledger).toEqual([{ model_id: MODEL, status: 'error', fallback_reason: 'auth' }]);
  const view = await status();
  expect(view.connections).toContainEqual(expect.objectContaining({ providerId: 'magpie', status: 'needs_reauth' }));
  expect(view).toMatchObject({ modelChoices: [], modelPreference: selected, availability: { mode: 'unavailable', canRun: false } });
  const exposed = JSON.stringify({
    view, failed, messages: application.store.chat(failed.botId), events: application.store.eventsAfter(0),
  });
  expect(exposed).not.toContain(PRIVATE_ERROR);
  expect(exposed).not.toContain(KEY);
  await expectRejectedWithoutWrites(application, gateway);
  gateway.failure = undefined;
  expect((await connect(gateway, 'synthetic-renewed')).statusCode).toBe(200);
  expect((await chat(application)).modelUsage).toMatchObject(selected);
  expect(calls(application)).toHaveLength(2);
});

test('a late chat 401 settles its own call without marking a newly saved Magpie credential', async () => {
  const old = await fake();
  const current = await fake();
  const application = await open();
  const selected = { providerId: 'magpie', modelId: MODEL };
  expect((await connect(old)).statusCode).toBe(200);
  expect((await setDefaultModel(selected)).statusCode).toBe(200);
  old.failure = { model: MODEL, status: 401 };
  const gate = pause(old, '/v1/chat/completions');
  const sent = await sendUnconfiguredChat(application);
  expect(sent.statusCode).toBe(202);
  await gate.arrived;
  const taskId = sent.json().taskId as string;
  const entered = deferred();
  const resume = deferred();
  const credentials = application.models.credentials;
  const list = credentials.list.bind(credentials);
  const delayed = vi.spyOn(credentials, 'list').mockImplementationOnce(async () => {
    entered.resolve();
    await resume.promise;
    return list();
  });
  const reconnect = Promise.resolve(connect(current, 'synthetic-renewed'));
  try {
    await entered.promise;
    expect(await credentials.read('magpie')).toMatchObject({ env: { MAGPIE_BASE_URL: current.url } });
    gate.release();
    await application.waitForTask(taskId, WAIT_MS);
    const ledger = application.store.db.prepare('SELECT model_id, status, fallback_reason FROM calls').all();
    expect(ledger).toEqual([{ model_id: MODEL, status: 'error', fallback_reason: 'auth' }]);
  } finally {
    gate.release();
    resume.resolve();
    delayed.mockRestore();
  }
  const result = await reconnect;
  expect(result.statusCode).toBe(200);
  expect(result.json()).toMatchObject({ modelPreference: selected, availability: { mode: 'live', canRun: true } });
  expect((await chat(application)).modelUsage).toMatchObject(selected);
  expect(current.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(1);
  expect(calls(application)).toHaveLength(2);
});

test.each(['refresh', 'failed replacement'])('a %s keeps the pending chat 401 authoritative for its credential', async action => {
  const gateway = await fake();
  const application = await open();
  expect((await connect(gateway)).statusCode).toBe(200);
  gateway.failure = { model: MODEL, status: 401 };
  const gate = pause(gateway, '/v1/chat/completions');
  const sent = await sendUnconfiguredChat(application);
  expect(sent.statusCode).toBe(202);
  await gate.arrived;
  try {
    if (action === 'refresh') {
      expect((await server!.inject({ method: 'POST', url: REFRESH })).statusCode).toBe(200);
    } else {
      const candidate = await fake();
      candidate.directoryFailure = { path: '/api/hello', status: 401 };
      expect((await connect(candidate)).statusCode).toBeGreaterThanOrEqual(400);
    }
  } finally {
    gate.release();
  }
  await application.waitForTask(sent.json().taskId, WAIT_MS);
  expect((await status()).connections).toContainEqual(expect.objectContaining({ providerId: 'magpie', status: 'needs_reauth' }));
  await expectRejectedWithoutWrites(application, gateway);
});

test.each([
  { path: '/api/hello', status: 401 },
  { path: '/v1/models', status: 403 },
])('refresh HTTP $status on $path blocks the saved connection before any model call', async failure => {
  const gateway = await fake();
  const application = await open();
  const selected = { providerId: 'magpie', modelId: MODEL };
  expect((await connect(gateway)).statusCode).toBe(200);
  expect((await setDefaultModel(selected)).statusCode).toBe(200);
  gateway.directoryFailure = failure;
  const refreshed = await server!.inject({ method: 'POST', url: REFRESH });
  expect(refreshed.statusCode).toBe(200);
  const view = refreshed.json();
  expect(view.connections).toContainEqual(expect.objectContaining({ providerId: 'magpie', status: 'needs_reauth' }));
  expect(view).toMatchObject({ modelChoices: [], modelPreference: selected, availability: { mode: 'unavailable', canRun: false } });
  expect(refreshed.body).not.toContain(PRIVATE_ERROR);
  expect(refreshed.body).not.toContain(KEY);
  await expectRejectedWithoutWrites(application, gateway);
  expect(calls(application)).toHaveLength(0);
  gateway.directoryFailure = undefined;
  expect((await connect(gateway, 'synthetic-renewed')).statusCode).toBe(200);
  expect((await chat(application)).modelUsage).toMatchObject(selected);
});

test('a default change between a task’s tool calls applies only to newly admitted tasks', async () => {
  const gateway = await fake();
  const application = await open();
  const first = { providerId: 'magpie', modelId: MODEL };
  const next = { ...first, modelId: 'synthetic/next' };
  gateway.catalog = { data: [{ id: first.modelId }, { id: next.modelId }] };
  gateway.tools = true;
  expect((await connect(gateway)).statusCode).toBe(200);
  expect((await setDefaultModel(first)).statusCode).toBe(200);
  const gate = pause(gateway, '/v1/chat/completions');
  const sent = await sendUnconfiguredChat(application);
  expect(sent.statusCode).toBe(202);
  const taskId = sent.json().taskId as string;
  await gate.arrived;
  try {
    expect((await setDefaultModel(next)).statusCode).toBe(200);
  } finally {
    gate.release();
  }
  await application.waitForTask(taskId, WAIT_MS);
  const original = application.tasks.get(taskId);
  expect(original).toMatchObject({ status: 'succeeded', modelUsage: first });
  expect(original.modelRoute?.candidates).toEqual([expect.objectContaining(first)]);
  gateway.tools = false;
  expect((await chat(application)).modelUsage).toMatchObject(next);
  const requested = gateway.requests.filter(request => request.path === '/v1/chat/completions');
  expect(requested.map(request => request.body.model)).toEqual([first.modelId, first.modelId, next.modelId]);
  expect(calls(application)).toHaveLength(3);
});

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
  gateway.failure = { model: selected.modelId, status: 503 };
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
    expect((await status()).availability).toEqual(previous.availability);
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
  expect(refreshed.json().availability).toMatchObject({ mode: 'live', canRun: true });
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

for (const pending of ['connect', 'refresh', 'refresh-401'] as const) {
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
      if (pending === 'refresh-401') old.directoryFailure = { path: '/v1/models', status: 401 };
      expect((await connect(current, 'synthetic-current-key')).statusCode).toBe(200);
    } finally {
      gate.release();
    }
    await settled;
    expect(await application.models.credentials.read('magpie')).toEqual({ type: 'api_key', key: 'synthetic-current-key',
      env: { MAGPIE_BASE_URL: current.url } });
    expect((await status()).magpie).toMatchObject({ baseUrl: current.url, modelCount: 1 });
    expect((await status()).magpie.catalogError).toBeUndefined();
    expect((await status()).routing.fast).toMatchObject({ providerId: 'magpie', modelId: 'synthetic/current' });
    const oldCount = old.requests.length;
    expect((await chat(application)).response).toContain(REPLY);
    expect(old.requests).toHaveLength(oldCount);
    expect(current.requests.at(-1)).toMatchObject({ path: '/v1/chat/completions', auth: 'Bearer synthetic-current-key' });
  });
}
