import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { createGatewayServer } from '../src/gateway/server.js';
import { GatewayStore } from '../src/gateway/store.js';

let dir: string;
let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
let gateway: FastifyInstance | undefined;
let store: GatewayStore | undefined;
const TOKEN = 'synthetic-only-upstream-key';
const MODEL = 'gpt-6.1-terra';
const PROVIDER = 'dailybot-enterprise';
const requests: { path: string; authorization: string | null; body: Record<string, unknown> }[] = [];

async function setup(beforeUsage?: () => Promise<void>) {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-enterprise-'));
  store = new GatewayStore(join(dir, 'gateway.sqlite'));
  requests.length = 0;
  gateway = createGatewayServer({
    store, upstreamUrl: 'https://s2api.yuncheng-group.com/v1', upstreamKey: TOKEN,
    openAIModel: MODEL,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      requests.push({ path: request.url, authorization: request.headers.get('authorization'), body: JSON.parse(await request.text()) });
      const chunks = [
        { id: 'chat-test', object: 'chat.completion.chunk', model: MODEL,
          choices: [{ index: 0, delta: { role: 'assistant', content: '企业模型合成回复' }, finish_reason: null }] },
        { id: 'chat-test', object: 'chat.completion.chunk', model: MODEL,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 4 } },
      ];
      return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  if (beforeUsage) gateway.addHook('onRequest', async request => {
    if (request.url === '/v1/usage') await beforeUsage();
  });
  await gateway.listen({ host: '127.0.0.1', port: 0 });
  const url = `http://127.0.0.1:${(gateway.server.address() as AddressInfo).port}`;
  app = await openApplication({ dataDir: join(dir, 'app'), enterpriseGatewayUrl: url, delayMs: 0 });
  server = await createHttpServer(app);
  return { url, code: store.issueEnterpriseCode('合成企业设备').code };
}

afterEach(async () => {
  await server?.close();
  await app?.close();
  await gateway?.close();
  store?.close();
  server = undefined;
  app = undefined;
  gateway = undefined;
  store = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

const activate = (code: string) => server!.inject({ method: 'POST', url: '/api/models/enterprise', payload: { code } });

test('no enterprise authorization means no enterprise route or upstream call', async () => {
  await setup();
  const status = (await server!.inject('/api/models')).json();
  expect(status.enterprise).toMatchObject({ available: true, status: 'disconnected' });
  expect(Object.values(status.routing)).not.toContainEqual(expect.objectContaining({ providerId: PROVIDER }));
  expect(requests).toHaveLength(0);
  expect((await activate('invalid-code')).statusCode).toBe(400);
  expect(requests).toHaveLength(0);
  expect(await app!.models.credentials.read(PROVIDER)).toBeUndefined();
});

test('activation routes through real Pi, substitutes upstream auth, keeps codes private and survives reopen', async () => {
  const { code, url } = await setup();
  const response = await activate(code);
  expect(response.statusCode).toBe(200);
  expect(response.json().enterprise).toMatchObject({ available: true, status: 'connected' });
  expect(response.body).not.toContain(code);
  expect(response.body).not.toContain(TOKEN);
  expect(requests).toHaveLength(0);
  const bot = app!.bots.list().find(item => item.isMain)!;
  const task = app!.tasks.send(bot.botId, '请说一句你好', 'enterprise-chat');
  await app!.waitForTask(task.taskId);
  expect(app!.tasks.get(task.taskId)).toMatchObject({ status: 'succeeded', modelUsage: { providerId: PROVIDER } });
  expect(app!.tasks.get(task.taskId).response).toContain('企业模型合成回复');
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    path: 'https://s2api.yuncheng-group.com/v1/chat/completions',
    authorization: `Bearer ${TOKEN}`, body: { model: MODEL },
  });
  expect(JSON.stringify(requests)).not.toContain(code);
  expect((await server!.inject('/api/models/enterprise/usage')).json()).toMatchObject({ available: true, used: 1 });
  expect(await readFile(join(dir, 'gateway.sqlite'), 'utf8')).not.toContain(code);
  expect(await readFile(join(dir, 'gateway.sqlite-wal'), 'utf8')).not.toContain(code);
  await server!.close();
  await app!.close();
  app = await openApplication({ dataDir: join(dir, 'app'), enterpriseGatewayUrl: url, delayMs: 0 });
  server = await createHttpServer(app);
  expect((await server.inject('/api/models')).json().enterprise.status).toBe('connected');
  expect((await activate('invalid-code')).statusCode).toBe(400);
  expect((await server.inject('/api/models')).json().enterprise.status).toBe('connected');
  expect((await server.inject({ method: 'DELETE', url: '/api/models/enterprise' })).statusCode).toBe(200);
  expect((await server.inject('/api/models')).json().enterprise.status).toBe('disconnected');
  expect(await app.models.credentials.read(PROVIDER)).toBeUndefined();
});

test('disabling authorization during validation cannot restore it with a late response', async () => {
  let entered!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>(done => { entered = done; });
  const held = new Promise<void>(done => { release = done; });
  const { code } = await setup(async () => { entered(); await held; });
  const validation = app!.models.activateEnterprise(code);
  const outcome = validation.then(() => 'saved', () => 'rejected');
  try {
    await waiting;
    await app!.models.disconnectEnterprise();
  } finally {
    release();
  }
  expect(await outcome).toBe('rejected');
  expect(await app!.models.credentials.read(PROVIDER)).toBeUndefined();
  expect((await server!.inject('/api/models')).json().enterprise.status).toBe('disconnected');
});

test('legacy free invites cannot enable enterprise authorization or consume upstream quota', async () => {
  await setup();
  const invite = store!.createInvite('legacy-free');
  const response = await gateway!.inject({ method: 'POST', url: '/v1/devices/redeem', payload: {
    code: invite.code, deviceName: 'legacy-device',
  } });
  expect(response.statusCode).toBe(400);
  const device = store!.redeem(invite.code, 'legacy-device')!;
  const usage = await gateway!.inject({ method: 'GET', url: '/v1/usage', headers: { authorization: `Bearer ${device.token}` } });
  expect(usage.statusCode).toBe(401);
  expect(requests).toHaveLength(0);
});

test('revocation prevents forwarding and marks enterprise authorization invalid', async () => {
  const { code } = await setup();
  expect((await activate(code)).statusCode).toBe(200);
  const auth = store!.authenticate(code);
  expect(auth && auth !== 'revoked').toBeTruthy();
  if (!auth || auth === 'revoked') throw new Error('missing issued authorization');
  store!.revokeDevice(auth.deviceId);
  const bot = app!.bots.list().find(item => item.isMain)!;
  const task = app!.tasks.send(bot.botId, '你好', 'revoked-enterprise');
  await app!.waitForTask(task.taskId);
  expect(app!.tasks.get(task.taskId).status).toBe('failed');
  expect(requests).toHaveLength(0);
  expect((await server!.inject('/api/models')).json().enterprise.status).toBe('needs_reauth');
});
