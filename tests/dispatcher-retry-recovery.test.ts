import { fork, type ChildProcess } from 'node:child_process';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { openApplication } from '../src/app/bootstrap.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import type { NotificationRecord } from '../src/notifications/service.js';
import { ProductStore } from '../src/storage/product-store.js';
import { RECOVERY_RETRY_BASE_MS } from '../src/tasks/dispatcher.js';
import { DRILL_TEST_TIMEOUT_MS, WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

interface Boundary {
  event: 'boundary';
  task: TaskRecord;
  calls: number;
  projectionCalls: number;
}

type Application = Awaited<ReturnType<typeof openApplication>>;
const apps = new Set<Application>();
const children = new Set<ChildProcess>();
const directories = new Set<string>();

async function stopped(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => child.once('exit', () => resolve()));
}

afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await stopped(child);
  }
  children.clear();
  for (const app of apps) await app.close();
  apps.clear();
  for (const dir of directories) await rm(dir, { recursive: true, force: true });
  directories.clear();
});

function boundary(child: ChildProcess): Promise<Boundary> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const onData = (data: Buffer) => { stderr = (stderr + data.toString()).slice(-8000); };
    const cleanup = () => {
      clearTimeout(timer);
      child.stderr?.off('data', onData);
      child.off('message', onMessage);
      child.off('exit', onExit);
    };
    const onMessage = (value: unknown) => {
      if (!value || typeof value !== 'object' || !('event' in value) || value.event !== 'boundary') return;
      cleanup();
      resolve(value as Boundary);
    };
    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`Retry worker exited ${code} before persisted boundary: ${stderr}`));
    };
    const timer = setTimeout(() => {
      cleanup();
      child.kill('SIGKILL');
      reject(new Error(`Retry worker timed out before persisted boundary: ${stderr}`));
    }, WORKER_MESSAGE_TIMEOUT_MS);
    child.stderr?.on('data', onData);
    child.on('message', onMessage);
    child.once('exit', onExit);
  });
}

async function seedAndKill() {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-dispatcher-retry-'));
  directories.add(dir);
  const child = fork(fileURLToPath(new URL('../scripts/dispatcher-retry-worker.ts', import.meta.url)), [dir], {
    execPath: process.execPath,
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  children.add(child);
  const reached = await boundary(child);
  child.kill('SIGKILL');
  await stopped(child);
  expect(child.signalCode).toBe('SIGKILL');
  expect(reached.projectionCalls).toBe(1);
  expect(reached.calls).toBeGreaterThan(0);

  // Inspect only after SIGKILL: the deadline must be in SQLite, not merely the dead dispatcher's memory.
  const store = new ProductStore(join(dir, 'product.sqlite'));
  try {
    const saved = store.get<TaskRecord>('task', reached.task.taskId)!;
    expect(saved).toEqual(reached.task);
    expect(saved.recoveryRetry).toEqual({
      attempt: 1,
      nextAttemptAt: new Date(Date.parse('2026-11-02T12:00:00.000Z') + RECOVERY_RETRY_BASE_MS).toISOString(),
      stage: 'projection',
    });
    expect(saved.conversationId).toBeTruthy();
    expect(store.chat(saved.botId).filter(message => message.role === 'assistant')).toHaveLength(0);
    expect(store.listWhere('deliverable', { botId: saved.botId })).toHaveLength(0);
    expect(store.listWhere('notification', { botId: saved.botId })).toHaveLength(0);
    expect(store.calls()).toBe(reached.calls);
  } finally {
    store.close();
  }
  return { dir, ...reached };
}

async function open(dir: string, now: () => Date, beforeProjection: () => void) {
  const app = await openApplication({
    dataDir: dir,
    dispatcherNow: now,
    testSimulation: true,
    testHooks: { beforeProjection },
  });
  apps.add(app);
  return app;
}

async function close(app: Application) {
  await app.close();
  apps.delete(app);
}

async function tickBeforeDeadline(app: Application, task: TaskRecord) {
  app.dispatcher.tick();
  await nextTurn();
  app.dispatcher.tick();
  await nextTurn();
  expect(app.tasks.get(task.taskId).recoveryRetry).toEqual(task.recoveryRetry);
}

function projected(app: Application, task: TaskRecord) {
  return {
    task: app.tasks.get(task.taskId),
    tasks: app.tasks.list(task.botId).map(record => record.taskId),
    replies: app.tasks.chat(task.botId).filter(message => message.taskId === task.taskId && message.role === 'assistant'),
    deliverables: app.store.listWhere('deliverable', { botId: task.botId }),
    notifications: app.store.listWhere<NotificationRecord>('notification', { botId: task.botId }),
    calls: app.store.calls(),
  };
}

test('SIGKILL after saved projection backoff waits for deadline and projects the original run exactly once', async () => {
  const seeded = await seedAndKill();
  const deadline = Date.parse(seeded.task.recoveryRetry!.nextAttemptAt);
  let clock = deadline - 1;
  let projectionCalls = 0;
  const app = await open(seeded.dir, () => new Date(clock), () => { projectionCalls += 1; });
  await tickBeforeDeadline(app, seeded.task);
  expect(projectionCalls).toBe(0);
  expect(app.store.calls()).toBe(seeded.calls);

  clock = deadline;
  const finished = await app.waitForTask(seeded.task.taskId, WORKER_MESSAGE_TIMEOUT_MS);
  expect(finished).toMatchObject({
    taskId: seeded.task.taskId,
    runId: seeded.task.runId,
    conversationId: seeded.task.conversationId,
    status: 'succeeded',
  });
  expect(finished.recoveryRetry).toBeUndefined();
  expect(projectionCalls).toBe(1);
  expect(await app.runtime.mappingCount()).toBe(1);
  const first = projected(app, seeded.task);
  expect(first.tasks).toEqual([seeded.task.taskId]);
  expect(first.calls).toBe(seeded.calls);
  expect(first.replies).toHaveLength(1);
  expect(first.deliverables).toHaveLength(1);
  expect(first.notifications).toHaveLength(1);
  await close(app);

  const restarted = await open(seeded.dir, () => new Date(deadline + RECOVERY_RETRY_BASE_MS), () => { projectionCalls += 1; });
  await restarted.waitForTask(seeded.task.taskId, WORKER_MESSAGE_TIMEOUT_MS);
  restarted.dispatcher.tick();
  await nextTurn();
  expect(projected(restarted, seeded.task)).toEqual(first);
  expect(await restarted.runtime.mappingCount()).toBe(1);
  expect(projectionCalls).toBe(1);
}, DRILL_TEST_TIMEOUT_MS);

test('cancelling saved backoff before its deadline survives restart without resurrecting the saved result', async () => {
  const seeded = await seedAndKill();
  const deadline = Date.parse(seeded.task.recoveryRetry!.nextAttemptAt);
  let clock = deadline - 1;
  let projectionCalls = 0;
  const app = await open(seeded.dir, () => new Date(clock), () => { projectionCalls += 1; });
  await tickBeforeDeadline(app, seeded.task);
  expect(projectionCalls).toBe(0);
  await app.cancelTask(seeded.task.taskId);
  expect(app.tasks.get(seeded.task.taskId)).toMatchObject({ status: 'cancelled', cancellationPending: false });
  expect(app.tasks.get(seeded.task.taskId).recoveryRetry).toBeUndefined();
  clock = deadline;
  await app.waitForTask(seeded.task.taskId, WORKER_MESSAGE_TIMEOUT_MS);
  await nextTurn();
  expect(projectionCalls).toBe(0);
  const cancelled = projected(app, seeded.task);
  expect(cancelled.tasks).toEqual([seeded.task.taskId]);
  expect(cancelled.calls).toBe(seeded.calls);
  expect(cancelled.replies).toHaveLength(0);
  expect(cancelled.deliverables).toHaveLength(0);
  expect(cancelled.notifications).toHaveLength(0);
  await close(app);

  const restarted = await open(seeded.dir, () => new Date(deadline + RECOVERY_RETRY_BASE_MS), () => { projectionCalls += 1; });
  await restarted.waitForTask(seeded.task.taskId, WORKER_MESSAGE_TIMEOUT_MS);
  restarted.dispatcher.tick();
  await nextTurn();
  expect(projected(restarted, seeded.task)).toEqual(cancelled);
  expect(await restarted.runtime.mappingCount()).toBe(1);
  expect(projectionCalls).toBe(0);
}, DRILL_TEST_TIMEOUT_MS);
