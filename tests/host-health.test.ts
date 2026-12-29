import { afterEach, expect, test } from 'vitest';
import { existsSync, realpathSync, symlinkSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { computeHealth, instanceId, parseHealthReport, SCHEDULER_STALL_MS } from '../src/app/health.js';
import { tryAcquireHostLock } from '../src/app/host-lock.js';
import { readBuildInfo } from '../src/app/build-info.js';

let dir: string;
let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;

afterEach(async () => {
  await server?.close();
  await app?.close();
  server = undefined;
  app = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

const now = new Date('2026-10-17T10:00:00.000Z');
const ago = (ms: number): Date => new Date(now.getTime() - ms);
const base = {
  now,
  startedAt: ago(90_000),
  schemaVersion: 7,
  activeTasks: 0,
  version: { version: 'dev', commit: 'abc', builtAt: '2026-10-17T09:00:00.000Z', dirty: false },
  instance: 'test-instance',
};

test('computeHealth is ok when both schedulers ticked recently', () => {
  const report = computeHealth({ ...base, routineTickAt: ago(500), dispatcherTickAt: ago(50) });
  expect(report.ok).toBe(true);
  expect(report.reasons).toEqual([]);
  expect(report.uptimeSec).toBe(90);
  expect(report.schemaVersion).toBe(7);
  expect(report.scheduler.routineTickAt).toBe(ago(500).toISOString());
});

test('computeHealth reports each stalled scheduler with a reason', () => {
  const stale = ago(SCHEDULER_STALL_MS + 1000);
  const routine = computeHealth({ ...base, routineTickAt: stale, dispatcherTickAt: ago(50) });
  expect(routine.ok).toBe(false);
  expect(routine.reasons).toEqual(['Routine 调度器超过 30 秒未执行']);
  const dispatcher = computeHealth({ ...base, routineTickAt: ago(50), dispatcherTickAt: stale });
  expect(dispatcher.reasons).toEqual(['任务分发器超过 30 秒未执行']);
  const both = computeHealth({ ...base, routineTickAt: stale, dispatcherTickAt: null });
  expect(both.reasons).toHaveLength(2);
});

test('computeHealth does not report a fresh host as stalled before the first ticks', () => {
  const report = computeHealth({ ...base, startedAt: ago(5000), routineTickAt: null, dispatcherTickAt: null });
  expect(report.ok).toBe(true);
  expect(report.reasons).toEqual([]);
});

test('computeHealth reports both schedulers when neither ticked since a long-ago start', () => {
  const report = computeHealth({ ...base, startedAt: ago(SCHEDULER_STALL_MS + 1000), routineTickAt: null, dispatcherTickAt: null });
  expect(report.ok).toBe(false);
  expect(report.reasons).toEqual(['Routine 调度器超过 30 秒未执行', '任务分发器超过 30 秒未执行']);
});

test('GET /api/health returns version and scheduler times from a running app', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-health-'));
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  server = await createHttpServer(app, { dataDir: dir });
  const reply = await server.inject({ url: '/api/health' });
  expect(reply.statusCode).toBe(200);
  const body = reply.json();
  expect(body.ok).toBe(true);
  expect(body.schemaVersion).toBeGreaterThan(0);
  expect(typeof body.scheduler.dispatcherTickAt).toBe('string');
  expect(typeof body.scheduler.dispatcherWakeAt).toBe('string');
  expect(typeof body.scheduler.routineWakeAt).toBe('string');
  expect(JSON.stringify(body)).not.toContain(dir);
  // Which install answers: derived from the data directory, without showing the path.
  expect(body.instance).toBe(instanceId(dir));
  expect(instanceId(realpathSync(dir))).toBe(instanceId(dir));
  const link = `${dir}-link`;
  symlinkSync(dir, link);
  expect(instanceId(link)).toBe(body.instance);
  await rm(link, { force: true });
  expect(instanceId(join(dir, 'other'))).not.toBe(body.instance);
  expect(parseHealthReport(body)?.instance).toBe(body.instance);
});

test('unpaired LAN request to /api/health is rejected', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-health-'));
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  server = await createHttpServer(app, { dataDir: dir, bindHost: '0.0.0.0', allowedHosts: ['192.168.1.8'] });
  const reply = await server.inject({ url: '/api/health', headers: { host: '192.168.1.8:4317' } });
  expect(reply.statusCode).toBe(401);
  expect(reply.json().error).toBe('请先配对此设备');
});

test('tryAcquireHostLock returns undefined while a host holds the directory', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-lock-'));
  const first = tryAcquireHostLock(dir);
  expect(first).toBeDefined();
  expect(tryAcquireHostLock(dir)).toBeUndefined();
  first?.release();
  const again = tryAcquireHostLock(dir);
  expect(again).toBeDefined();
  again?.release();
});

test('tryAcquireHostLock does not create a missing directory', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-lock-'));
  const missing = join(dir, 'absent');
  const lock = tryAcquireHostLock(missing);
  expect(lock).toBeDefined();
  lock?.release();
  expect(existsSync(missing)).toBe(false);
});

test('readBuildInfo returns null for missing or malformed files', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-build-'));
  expect(readBuildInfo(dir)).toBeNull();
  await writeFile(join(dir, 'build-info.json'), '{not json');
  expect(readBuildInfo(dir)).toBeNull();
  await writeFile(join(dir, 'build-info.json'), JSON.stringify({ commit: 1 }));
  expect(readBuildInfo(dir)).toBeNull();
  const info = { version: 'dev', commit: 'abc', builtAt: '2026-10-17T09:00:00.000Z', dirty: true };
  await writeFile(join(dir, 'build-info.json'), JSON.stringify(info));
  expect(readBuildInfo(dir)).toEqual(info);
});

test('computeHealth reports the active task count', () => {
  const report = computeHealth({ ...base, activeTasks: 3, routineTickAt: ago(500), dispatcherTickAt: ago(50) });
  expect(report.activeTasks).toBe(3);
});

test('parseHealthReport accepts an old host without version field and reports dev', () => {
  const oldHost = {
    ok: true,
    reasons: [],
    version: { commit: 'abc', builtAt: '2026-10-17T09:00:00.000Z', dirty: false },
    schemaVersion: 7,
    uptimeSec: 5,
    scheduler: { routineTickAt: null, dispatcherTickAt: null },
  };
  const report = parseHealthReport(oldHost);
  expect(report?.version?.version).toBe('dev');
  expect(report?.activeTasks).toBe(0);
});
