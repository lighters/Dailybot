import { afterEach, expect, test } from 'vitest';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { DeviceAccess } from '../src/devices/access.js';
import { ProductStore } from '../src/storage/product-store.js';
import { ModelService } from '../src/models/service.js';
import { RequestBudget } from '../src/runtime/budget.js';
let dir: string; let app: Application; let server: Awaited<ReturnType<typeof createHttpServer>>;
afterEach(async () => { await server?.close(); await app?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });
const host = '192.168.1.8:4317';
const origin = `http://${host}`;
async function setup() {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-devices-'));
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  server = await createHttpServer(app, { dataDir: dir, bindHost: '0.0.0.0', allowedHosts: ['192.168.1.8'] });
  return (JSON.parse(await readFile(join(dir, 'device-pairing.json'), 'utf8')) as { secret: string }).secret;
}
async function pair(secret: string) {
  const reply = await server.inject({ method: 'POST', url: '/api/devices/pair', headers: { host, origin }, payload: { secret } });
  expect(reply.statusCode).toBe(200);
  expect(reply.headers['set-cookie']).toContain('HttpOnly; SameSite=Strict');
  return String(reply.headers['set-cookie']).split(';')[0];
}
test('paired desktop and mobile use the same durable Bot, task and history; session survives server recreation', async () => {
  const secret = await setup(); const desktop = await pair(secret); const mobile = await pair(secret);
  expect((await stat(join(dir, 'device-pairing.json'))).mode & 0o777).toBe(0o600);
  const created = await server.inject({ method: 'POST', url: '/api/bots', headers: { host, origin, cookie: desktop }, payload: { name: 'Shared', requestId: 'shared' } });
  const id = created.json().bot.botId;
  const sent = await server.inject({ method: 'POST', url: `/api/bots/${id}/messages`, headers: { host, origin, cookie: mobile }, payload: { content: '准备周会', requestId: 'message' } });
  expect(sent.statusCode).toBe(202); await app.waitForTask(sent.json().taskId);
  const desktopChat = (await server.inject({ url: `/api/bots/${id}/chat`, headers: { host, cookie: desktop } })).json();
  const mobileChat = (await server.inject({ url: `/api/bots/${id}/chat`, headers: { host, cookie: mobile } })).json();
  expect(desktopChat).toEqual(mobileChat); expect(desktopChat.tasks[0].taskId).toBe(sent.json().taskId);
  await server.close(); await app.close();
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  server = await createHttpServer(app, { dataDir: dir, bindHost: '0.0.0.0', allowedHosts: ['192.168.1.8'] });
  expect((await server.inject({ url: `/api/bots/${id}/chat`, headers: { host, cookie: mobile } })).json()).toEqual(mobileChat);
  expect(app.metrics().liveRequests).toBe(0);
});
test('LAN rejects unauthenticated access, forged cookie, public peers, unknown hosts and cross-origin mutations', async () => {
  const secret = await setup();
  expect((await server.inject({ url: '/api/bots', headers: { host } })).statusCode).toBe(401);
  expect((await server.inject({ url: '/api/devices/status', headers: { host } })).json()).not.toHaveProperty('eventCursor');
  expect((await server.inject({ url: '/api/bots', headers: { host, cookie: 'dailybot_device=9999999999999.nonce.forged' } })).statusCode).toBe(401);
  expect((await server.inject({ url: '/api/devices/status', headers: { host: 'evil.example' } })).statusCode).toBe(403);
  expect((await server.inject({ url: '/api/devices/status', headers: { host }, remoteAddress: '8.8.8.8' })).statusCode).toBe(403);
  const cookie = await pair(secret);
  for (const badOrigin of [undefined, 'https://evil.example', 'http://192.168.1.9:4317']) {
    expect((await server.inject({ method: 'POST', url: '/api/bots', headers: { host, cookie, ...(badOrigin ? { origin: badOrigin } : {}) }, payload: { requestId: 'csrf' } })).statusCode).toBe(403);
  }
  expect((await server.inject({ url: '/api/bots', headers: { host, cookie: cookie.replace(/.$/u, 'X') } })).statusCode).toBe(401);
  expect(JSON.stringify((await server.inject({ url: '/api/devices/status', headers: { host } })).json())).not.toContain(secret);
});
test('workspace routes persist routines and library on the same Bot and validate ownership', async () => {
  const secret = await setup(), cookie = await pair(secret), headers = { host, origin, cookie };
  const created = await server.inject({ method: 'POST', url: '/api/bots', headers, payload: { name: 'Workspace', requestId: 'workspace' } });
  const id = created.json().bot.botId;
  const schedule = { name: '每周准备', prompt: '准备会议', intervalMinutes: 60, requestId: 'routine' };
  const routine = await server.inject({ method: 'POST', url: `/api/bots/${id}/routines`, headers, payload: schedule });
  expect(routine.statusCode).toBe(201);
  expect((await server.inject({ method: 'POST', url: `/api/bots/${id}/routines`, headers, payload: schedule })).json().id).toBe(routine.json().id);
  expect((await server.inject({ method: 'POST', url: `/api/bots/${id}/routines/${routine.json().id}/state`, headers, payload: { paused: true } })).json().paused).toBe(true);
  const entry = await server.inject({ method: 'POST', url: `/api/bots/${id}/library`, headers, payload: { title: '准则', content: '保留原文', requestId: 'library' } });
  expect(entry.statusCode).toBe(201);
  const details = (await server.inject({ url: `/api/bots/${id}/details`, headers })).json();
  expect(details.routines[0].paused).toBe(true); expect(details.library[0].id).toBe(entry.json().id);
  expect(details.computer.accessMode).toBe('paired-lan');
  expect((await server.inject({ method: 'DELETE', url: `/api/bots/${id}/library/${entry.json().id}`, headers })).json()).toEqual({ deleted: true });
  expect((await server.inject({ url: `/api/bots/${id}/details`, headers })).json().library).toEqual([]);
  expect((await server.inject({ method: 'POST', url: `/api/bots/${id}/routines`, headers, payload: { ...schedule, intervalMinutes: 1 } })).statusCode).toBe(400);
});
test('LAN is explicit and rejects public host configuration', () => {
  expect(new DeviceAccess().bindHost).toBe('127.0.0.1');
  expect(() => new DeviceAccess({ dataDir: '/tmp', bindHost: '0.0.0.0' })).toThrow('ALLOWED_HOSTS');
  expect(() => new DeviceAccess({ dataDir: '/tmp', bindHost: '0.0.0.0', allowedHosts: ['example.com'] })).toThrow('私网');
});
test('in LAN mode the Mac client reaches only the notification delivery routes without pairing', async () => {
  await setup();
  const mac = { host: 'localhost:4317', origin: 'http://localhost:4317' };
  const report = await server.inject({ method: 'PUT', url: '/api/notifications/client', headers: mac, payload: { permission: 'granted' } });
  expect(report.statusCode).toBe(200);
  expect((await server.inject({ url: '/api/bots', headers: mac })).statusCode).toBe(401);
  const lan = { host, origin };
  const fromLanHost = await server.inject({ method: 'POST', url: '/api/notifications/claim', headers: lan, payload: {} });
  expect(fromLanHost.statusCode).toBe(401);
});
test('invite pairs localhost and exposes code only to actual loopback peer plus loopback host', async () => {
  const secret = await setup();
  for (const [peer, target] of [['192.168.1.20', 'localhost:4317'], ['127.0.0.1', host]]) {
    const response = await server.inject({ method: 'POST', url: '/api/devices/invite', remoteAddress: peer, headers: { host: target, origin: `http://${target}` }, payload: {} });
    expect(response.statusCode).toBe(403); expect(response.body).not.toContain(secret);
  }
  const response = await server.inject({ method: 'POST', url: '/api/devices/invite', headers: { host: 'localhost:4317', origin: 'http://localhost:4317' }, payload: {} });
  expect(response.statusCode).toBe(200); expect(response.json().pairingCode).toBe(secret);
  expect(response.json().urls).toEqual([origin]);
  expect(response.headers['set-cookie']).toContain('HttpOnly');
});
test('old Astra selection migrates to Sol and other user choices are preserved', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-model-default-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  try {
    store.put('settings', 'model', { mode: 'chatgpt', providerId: 'openai', modelId: 'gpt-6-astra' });
    const models = new ModelService(dir, store, new RequestBudget(store));
    expect(models.selection().modelId).toBe('gpt-6.1-sol');
    store.put('settings', 'model', { mode: 'chatgpt', providerId: 'openai', modelId: 'gpt-6-sol' });
    expect(new ModelService(dir, store, new RequestBudget(store)).selection().modelId).toBe('gpt-6-sol');
    expect(store.liveCalls()).toBe(0);
  } finally { store.close(); }
});
