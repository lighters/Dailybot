import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { WorkspaceService } from '../src/bots/workspace.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import {
  CLAIM_TIMEOUT_MS,
  GROUP_THRESHOLD,
  NotificationService,
  STALE_AFTER_MS,
  type NotificationRecord,
} from '../src/notifications/service.js';

type Fixture = { dir: string; store?: ProductStore; workspace?: WorkspaceService; app?: Application };
const fixtures: Fixture[] = [];
const servers: Awaited<ReturnType<typeof createHttpServer>>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const f of fixtures.splice(0)) {
    await f.app?.close();
    f.workspace?.close();
    f.store?.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-notify-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const workspace = new WorkspaceService(store, tasks, bots);
  workspace.close();
  fixtures.push({ dir, store, workspace });
  const bot = bots.create({ name: '下班助手', purpose: '提醒下班' }, 'bot').bot;
  // Records are stamped with the real clock, so the service clock starts there and only moves forward.
  const start = Date.now();
  let clock = start;
  const notifications = new NotificationService(store, () => clock);
  const advance = (ms: number) => {
    clock += ms;
  };
  let runs = 0;
  // One due once-plan per call; its run is admitted by the scheduler like a real occurrence.
  const runRoutine = (name = '下班提醒') => {
    runs += 1;
    const at = new Date(Date.now() + 60_000 * runs).toISOString();
    const routine = workspace.createRoutine(bot.botId, {
      name, prompt: '提醒我下班', schedule: { kind: 'once', at }, requestId: `routine-${runs}`,
    });
    workspace.tick(Date.parse(at) + 1);
    return tasks.list(bot.botId).find(t => t.routineExecution?.routineId === routine.id)!;
  };
  return { dir, store, bots, tasks, workspace, bot, notifications, advance, runRoutine, start };
}

function all(store: ProductStore) {
  return store.list<NotificationRecord>('notification');
}

test('a finished plan run leaves exactly one pending notification with the plan name and reply', () => {
  const f = setup();
  const run = f.runRoutine();
  expect(all(f.store)).toEqual([]);
  f.tasks.finish(run.taskId, 'succeeded', '## 到点了\n\n该下班了，记得带伞。');
  f.tasks.finish(run.taskId, 'succeeded', '重复结束不会生效');
  const records = all(f.store);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({
    id: `routine:${run.taskId}`, kind: 'routine', botId: f.bot.botId, taskId: run.taskId,
    title: '下班助手 · 下班提醒', body: '到点了 该下班了，记得带伞。', status: 'pending',
  });
  expect(records[0].seenAt).toBeUndefined();
});

test('a failed plan run is announced as unfinished; chat replies and cancelled runs are not', () => {
  const f = setup();
  const failed = f.runRoutine();
  f.tasks.finish(failed.taskId, 'failed', undefined, '模型不可用');
  const cancelled = f.runRoutine('另一个');
  f.tasks.finish(cancelled.taskId, 'cancelled');
  const chat = f.tasks.send(f.bot.botId, '你好', 'chat-1');
  f.tasks.finish(chat.taskId, 'succeeded', '你好');
  const records = all(f.store);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ title: '下班助手 · 下班提醒未完成', status: 'pending' });
  expect(records[0].body).toContain('打开聊天查看');
});

test('a long reply is cut for the notification body', () => {
  const f = setup();
  const run = f.runRoutine();
  f.tasks.finish(run.taskId, 'succeeded', '字'.repeat(500));
  expect(all(f.store)[0].body).toHaveLength(121);
  expect(all(f.store)[0].body.endsWith('…')).toBe(true);
});

test('a claimed notification is handed out once, even after the host restarts', async () => {
  const f = setup();
  const run = f.runRoutine();
  f.tasks.finish(run.taskId, 'succeeded', '该下班了');
  const first = f.notifications.claim();
  expect(first).toEqual([{
    id: `routine:${run.taskId}`, ids: [`routine:${run.taskId}`], title: '下班助手 · 下班提醒', body: '该下班了',
    botId: f.bot.botId,
  }]);
  expect(f.notifications.claim()).toEqual([]);
  f.notifications.ack([`routine:${run.taskId}`], 'sent');
  expect(all(f.store)[0]).toMatchObject({ status: 'sent', deliveredAt: new Date(f.start).toISOString() });

  const fixture = fixtures.find(item => item.store === f.store)!;
  f.store.close();
  fixture.store = undefined;
  fixture.app = await openApplication({ dataDir: f.dir, delayMs: 1, testSimulation: true });
  expect(fixture.app.notifications.claim()).toEqual([]);
  expect(fixture.app.store.list<NotificationRecord>('notification')).toHaveLength(1);
});

test('a claim that is never answered becomes unknown and is not shown again', () => {
  const f = setup();
  const run = f.runRoutine();
  f.tasks.finish(run.taskId, 'succeeded', '该下班了');
  expect(f.notifications.claim()).toHaveLength(1);
  f.advance(CLAIM_TIMEOUT_MS + 1);
  expect(f.notifications.claim()).toEqual([]);
  expect(all(f.store)[0]).toMatchObject({ status: 'unknown' });
  // A late answer from the crashed client still records what happened.
  f.notifications.ack([`routine:${run.taskId}`], 'sent');
  expect(all(f.store)[0]).toMatchObject({ status: 'sent' });
});

test('results waiting longer than the catch-up window, or already seen, are not shown', () => {
  const f = setup();
  const stale = f.runRoutine();
  f.tasks.finish(stale.taskId, 'succeeded', '旧的');
  // The client was quit for longer than the catch-up window.
  const old = f.store.get<NotificationRecord>('notification', `routine:${stale.taskId}`)!;
  const createdAt = new Date(f.start - STALE_AFTER_MS - 1).toISOString();
  f.store.put('notification', old.id, { ...old, createdAt });
  const seen = f.runRoutine('看过的');
  f.tasks.finish(seen.taskId, 'succeeded', '已在聊天里看过');
  f.notifications.markSeen(f.bot.botId);
  expect(f.notifications.claim()).toEqual([]);
  const byTask = Object.fromEntries(all(f.store).map(r => [r.taskId, r]));
  expect(byTask[stale.taskId]).toMatchObject({ status: 'skipped', reason: 'stale' });
  expect(byTask[seen.taskId]).toMatchObject({ status: 'skipped', reason: 'seen' });
  expect(byTask[seen.taskId].seenAt).toBeDefined();
});

test('more pending results than the group threshold are shown as one summary', () => {
  const f = setup();
  const ids: string[] = [];
  for (let i = 0; i <= GROUP_THRESHOLD; i++) {
    const run = f.runRoutine(`计划${i}`);
    f.tasks.finish(run.taskId, 'succeeded', `结果${i}`);
    ids.push(`routine:${run.taskId}`);
  }
  const claimed = f.notifications.claim();
  expect(claimed).toHaveLength(1);
  expect(claimed[0]).toMatchObject({ title: 'Dailybot', body: `有 ${GROUP_THRESHOLD + 1} 条计划结果`, ids });
  expect(claimed[0].botId).toBeUndefined();
  f.notifications.ack(claimed[0].ids, 'sent');
  expect(all(f.store).every(r => r.status === 'sent')).toBe(true);
});

test('the unknown permission is saved and read back, and an older granted record still reads', () => {
  const f = setup();
  expect(f.notifications.reportClient('unknown')).toEqual({ pending: 0 });
  expect(f.notifications.status().client).toMatchObject({ permission: 'unknown', connected: true });
  f.store.put('notification-client', 'mac', { permission: 'granted', updatedAt: new Date(0).toISOString() });
  expect(f.notifications.status().client).toMatchObject({ permission: 'granted' });
});

test('a denied permission records the failure and keeps the result unread in the app', () => {
  const f = setup();
  const run = f.runRoutine();
  f.tasks.finish(run.taskId, 'succeeded', '该下班了');
  expect(f.notifications.reportClient('denied')).toEqual({ pending: 1 });
  const [item] = f.notifications.claim();
  f.notifications.ack(item.ids, 'failed', 'permission-denied');
  expect(all(f.store)[0]).toMatchObject({ status: 'failed', reason: 'permission-denied' });
  expect(f.notifications.unseenByBot()).toEqual({ [f.bot.botId]: 1 });
  expect(f.notifications.deliveriesForBot(f.bot.botId)).toEqual({
    [run.taskId]: { status: 'failed', reason: 'permission-denied', seenAt: undefined },
  });
  const status = f.notifications.status();
  expect(status.client).toMatchObject({ permission: 'denied', connected: true });
  f.advance(60_000);
  expect(f.notifications.status().client?.connected).toBe(false);
  f.notifications.markSeen(f.bot.botId);
  expect(f.notifications.unseenByBot()).toEqual({});
});

test('a test notification is claimed like a plan result and is never unread', () => {
  const f = setup();
  const created = f.notifications.createTest();
  expect(created).toMatchObject({ kind: 'test', status: 'pending', title: 'Dailybot 测试通知' });
  const [item] = f.notifications.claim();
  expect(item.ids).toEqual([created.id]);
  expect(item.botId).toBeUndefined();
  f.notifications.ack(item.ids, 'sent');
  expect(f.notifications.status().recent[0]).toMatchObject({ id: created.id, status: 'sent' });
  expect(f.notifications.unseenByBot()).toEqual({});
});

async function lanServer() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-notify-http-'));
  const app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  fixtures.push({ dir, app });
  const server = await createHttpServer(app, {
    dataDir: join(dir, 'app'), bindHost: '0.0.0.0', allowedHosts: ['192.168.1.8'],
  });
  servers.push(server);
  const { secret } = JSON.parse(readFileSync(join(dir, 'app', 'device-pairing.json'), 'utf8')) as { secret: string };
  const paired = await server.inject({
    method: 'POST', url: '/api/devices/pair', remoteAddress: '192.168.1.20',
    headers: { host: '192.168.1.8:4317', origin: 'http://192.168.1.8:4317' }, payload: { secret },
  });
  const phone = {
    remoteAddress: '192.168.1.20',
    headers: {
      host: '192.168.1.8:4317', origin: 'http://192.168.1.8:4317',
      cookie: String(paired.headers['set-cookie']).split(';')[0],
    },
  };
  return { app, server, phone };
}

test('only the client on this Mac may claim, answer or report permission; any device may read and mark seen', async () => {
  const { app, server, phone } = await lanServer();
  const main = app.bots.list().find(bot => bot.isMain)!;
  for (const [method, url, payload] of [
    ['PUT', '/api/notifications/client', { permission: 'granted' }],
    ['POST', '/api/notifications/claim', {}],
    ['POST', '/api/notifications/ack', { ids: ['x'], result: 'sent' }],
  ] as const) {
    const reply = await server.inject({ method, url, payload, ...phone });
    expect(reply.statusCode).toBe(403);
  }
  expect((await server.inject({ url: '/api/notifications', ...phone })).statusCode).toBe(200);
  const seen = await server.inject({ method: 'POST', url: `/api/bots/${main.botId}/notifications/seen`, payload: {}, ...phone });
  expect(seen.statusCode).toBe(200);
});

test('the Mac client loop over HTTP: report, test, claim, answer, read back', async () => {
  const { app, server } = await lanServer();
  // The client on this Mac sends its own origin and has no pairing cookie.
  const mac = { headers: { origin: 'http://localhost' } };
  const report = await server.inject({ method: 'PUT', url: '/api/notifications/client', payload: { permission: 'granted' }, ...mac });
  expect(report.json()).toEqual({ pending: 0 });
  const created = await server.inject({ method: 'POST', url: '/api/notifications/test', payload: {}, ...mac });
  expect(created.statusCode).toBe(200);
  const claim = await server.inject({ method: 'POST', url: '/api/notifications/claim', payload: {}, ...mac });
  const [item] = claim.json().items as { ids: string[] }[];
  const ack = await server.inject({ method: 'POST', url: '/api/notifications/ack', payload: { ids: item.ids, result: 'sent' }, ...mac });
  expect(ack.statusCode).toBe(200);
  // Reading needs a paired device in LAN mode; the client never reads.
  const status = app.notifications.status();
  expect(status.client).toMatchObject({ permission: 'granted', connected: true });
  expect(status.recent[0]).toMatchObject({ kind: 'test', status: 'sent' });
  const unknown = await server.inject({ method: 'PUT', url: '/api/notifications/client', payload: { permission: 'unknown' }, ...mac });
  expect(unknown.statusCode).toBe(200);
  const bad = await server.inject({ method: 'PUT', url: '/api/notifications/client', payload: { permission: 'maybe' }, ...mac });
  expect(bad.statusCode).toBe(400);
  const badAck = await server.inject({ method: 'POST', url: '/api/notifications/ack', payload: { ids: [], result: 'sent' }, ...mac });
  expect(badAck.statusCode).toBe(400);
});
