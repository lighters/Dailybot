import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { computeHealth, parseHealthReport } from '../src/app/health.js';
import { BotService } from '../src/bots/service.js';
import { WorkspaceService, type BotRoutine } from '../src/bots/workspace.js';
import type { RuntimePort } from '../src/runtime/port.js';
import type { ConnectorService } from '../src/connectors/framework/service.js';
import { MAIL_POLL_INTERVAL_MS } from '../src/routines/mail-trigger.js';
import { ProductStore } from '../src/storage/product-store.js';
import { Dispatcher } from '../src/tasks/dispatcher.js';
import { TaskService } from '../src/tasks/service.js';

const success = { conversationId: 'offline', status: 'succeeded' as const, response: '完成', error: '' };
let store: ProductStore;
let bots: BotService;
let botId: string;
let tasks: TaskService;
let dispatcher: Dispatcher | undefined;
let workspace: WorkspaceService;
const send = (id: string) => tasks.send(botId, '离线交办', id);
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const plan = (id: string, ms: number) => workspace.createRoutine(botId, {
  name: '到期提醒', prompt: '整理记录', requestId: id, schedule: { kind: 'once', at: iso(ms) },
});
const elapse = (ms: number) => vi.advanceTimersByTimeAsync(ms);
function start(run: RuntimePort['run']) {
  dispatcher = new Dispatcher(tasks, { run, async cancel() {}, async close() {}, async mappingCount() { return 0; } }, store, {});
  return dispatcher;
}

beforeEach(() => {
  vi.useFakeTimers({
    now: Date.parse('2026-12-29T00:00:00Z'), toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  });
  store = new ProductStore(':memory:');
  bots = new BotService(store);
  botId = bots.list()[0].botId;
  tasks = new TaskService(store, bots, 12, 0);
  workspace = new WorkspaceService(store, tasks, bots);
});
afterEach(async () => {
  workspace.close();
  await workspace.mailTriggers?.close();
  await workspace.issueWatches?.close();
  await dispatcher?.close();
  dispatcher = undefined;
  store.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test('idle schedulers sleep past the old health threshold and still check for lost notifications', async () => {
  const active = vi.spyOn(tasks, 'active');
  const list = vi.spyOn(store, 'list');
  const run = vi.fn(async () => success);
  const host = start(run);
  await elapse(45_000);
  expect(active.mock.calls.length).toBeLessThanOrEqual(2);
  expect(list.mock.calls.filter(([kind]) => kind === 'bot-routine').length).toBeLessThanOrEqual(2);
  const health = () => computeHealth({
    now: new Date(), startedAt: new Date(Date.now() - 120_000), schemaVersion: 1, activeTasks: 0, instance: 'test', version: null,
    routineTickAt: workspace.lastTickAt, dispatcherTickAt: host.lastTickAt,
    routineWakeAt: workspace.nextWakeAt, dispatcherWakeAt: host.nextWakeAt,
  });
  expect(health().ok).toBe(true);
  expect(parseHealthReport(health())?.scheduler.dispatcherWakeAt).toBe(host.nextWakeAt?.toISOString());
  expect(parseHealthReport(health())?.scheduler.routineWakeAt).toBe(workspace.nextWakeAt?.toISOString());

  // A missed event (e.g. a record written through a second SQLite handle) must not strand a task or plan.
  const task = send('template');
  const routine = plan('template', 90_000);
  await elapse(1000);
  expect(run).toHaveBeenCalledTimes(1);
  const write = store.db.prepare('INSERT INTO records (kind,id,data) VALUES (?,?,?)');
  const at = iso(-10);
  write.run('task', 'missed', JSON.stringify({ ...task, taskId: 'missed', runId: 'missed' }));
  write.run('bot-routine', 'due', JSON.stringify({ ...routine, id: 'due', nextRunAt: at, schedule: { kind: 'once', at } }));
  await elapse(61_000);
  expect(tasks.get('missed').status).toBe('succeeded');
  expect(store.get<BotRoutine>('bot-routine', 'due')?.paused).toBe(true);
  expect(run).toHaveBeenCalledTimes(3);
  // Freeze the timer queue and age both clocks beyond the advertised deadlines.
  vi.setSystemTime(Date.now() + 91_000);
  expect(health().reasons).toEqual(['Routine 调度器超过 30 秒未执行', '任务分发器超过 30 秒未执行']);
});

test('committed bursts dispatch promptly without wait(), rollback, duplicate starts or unrelated scans', async () => {
  const run = vi.fn(async () => success);
  const host = start(run);
  const active = vi.spyOn(tasks, 'active');
  expect(() => tasks.send(botId, '回滚', 'rollback', { onAdmitted() { throw new Error('rollback'); } })).toThrow('rollback');
  store.appendEvent({ type: 'notification.updated', data: {} });
  await elapse(10);
  expect(active).not.toHaveBeenCalled();
  const first = send('first');
  send('first');
  const second = send('second');
  const cancelled = send('cancelled');
  expect(run).not.toHaveBeenCalled();
  await host.cancel(cancelled.taskId);
  await elapse(10);
  expect(tasks.get(first.taskId).status).toBe('succeeded');
  expect(tasks.get(second.taskId).status).toBe('succeeded');
  expect(tasks.get(cancelled.taskId).status).toBe('cancelled');
  expect(run).toHaveBeenCalledTimes(2);
  expect(active.mock.calls.length).toBeLessThanOrEqual(3);
  send('closing');
  await host.close();
  const count = active.mock.calls.length;
  send('after-close');
  await elapse(120_000);
  expect(active).toHaveBeenCalledTimes(count);
  expect(run).toHaveBeenCalledTimes(2);
});

test('a runtime failure re-arms the exact persisted deadline and cancellation disarms further attempts', async () => {
  const run = vi.fn(async () => { throw new Error('offline'); });
  const host = start(run);
  const first = send('retry');
  await elapse(10);
  expect(run).toHaveBeenCalledTimes(1);
  const due = Date.parse(tasks.get(first.taskId).recoveryRetry!.nextAttemptAt);
  await elapse(due - Date.now() - 1);
  expect(run).toHaveBeenCalledTimes(1);
  await elapse(1);
  expect(run).toHaveBeenCalledTimes(2);
  await host.cancel(first.taskId);
  await elapse(61_000);
  expect(run).toHaveBeenCalledTimes(2);
});

test('startup prioritizes the nearest retry and completion frees a busy repair slot without polling', async () => {
  const first = send('later');
  const second = send('sooner');
  for (const task of [first, second]) {
    tasks.patch(task.taskId, {
      recoveryRetry: { attempt: 1, nextAttemptAt: iso(task === first ? 853 : 247), stage: 'projection' },
    });
  }
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  start(async task => {
    started.push(task.taskId);
    if (task.taskId === second.taskId) await gate;
    return success;
  });
  try {
    await elapse(246);
    expect(started).toEqual([]);
    await elapse(1);
    expect(started).toEqual([second.taskId]);
    const active = vi.spyOn(tasks, 'active');
    await elapse(5000);
    expect(active.mock.calls.length).toBeLessThanOrEqual(3);
    expect(started).toEqual([second.taskId]);
  } finally {
    release();
  }
  await elapse(10);
  expect(started).toEqual([second.taskId, first.taskId]);
});

test('retiming, pausing and removing plans re-evaluate the nearest due time while idle', async () => {
  await elapse(2000);
  const first = plan('first', 25_000);
  const paused = plan('paused', 130);
  const removed = plan('removed', 150);
  workspace.setRoutine(botId, paused.id, true);
  workspace.deleteRoutine(botId, removed.id);
  const at = iso(317);
  workspace.updateRoutine(botId, first.id, { schedule: { kind: 'once', at } }, first.revision);
  await elapse(316);
  expect(tasks.list()).toEqual([]);
  await elapse(1);
  expect(tasks.list().map(task => task.routineExecution?.scheduledAt)).toEqual([at]);
  await elapse(30_000);
  expect(tasks.list()).toHaveLength(1);
  workspace.close();
  plan('closed', 50);
  await elapse(65_000);
  expect(tasks.list()).toHaveLength(1);
});

test('wall-clock jumps coalesce missed runs and retry only once without an explicit tick', async () => {
  const task = send('suspend');
  tasks.patch(task.taskId, { recoveryRetry: { attempt: 1, nextAttemptAt: iso(26_000), stage: 'runtime' } });
  workspace.createRoutine(botId, { name: '定期汇总', prompt: '整理记录', intervalMinutes: 5, requestId: 'repeat' });
  const started: string[] = [];
  start(async task => { started.push(task.taskId); return success; });
  await elapse(1500);
  vi.setSystemTime(Date.now() + 3 * 86_400_000);
  await elapse(5500);
  expect(started).toContain(task.taskId);
  expect(started).toHaveLength(2);
  await elapse(65_000);
  expect(started).toHaveLength(2);
  expect(tasks.list().filter(task => task.routineExecution)).toHaveLength(1);
});

test('an admission from a resumed parent wakes its child and the child borrows the repair slot for a retry', async () => {
  const parent = send('parent');
  tasks.patch(parent.taskId, { recoveryRetry: { attempt: 1, nextAttemptAt: iso(-1), stage: 'runtime' } });
  const stop = new AbortController();
  const started: string[] = [];
  let childId = '';
  start(async task => {
    started.push(task.taskId);
    if (task.taskId === parent.taskId) {
      childId = send('child').taskId;
      tasks.patch(childId, { parentTaskId: task.taskId });
      await tasks.waitForSettled(childId, stop.signal);
    } else if (!task.recoveryRetry) {
      throw new Error('child interrupted');
    }
    return success;
  });
  try {
    await elapse(50);
    expect(started).toEqual([parent.taskId, childId]);
    await elapse(1000);
    expect(started).toEqual([parent.taskId, childId, childId]);
    expect(tasks.get(parent.taskId).status).toBe('succeeded');
  } finally {
    stop.abort();
  }
});

test('moving the clock back never starts a future retry or a plan early', async () => {
  const task = send('retry');
  tasks.patch(task.taskId, { recoveryRetry: { attempt: 1, nextAttemptAt: iso(500), stage: 'runtime' } });
  plan('scheduled', 500);
  const run = vi.fn(async () => success);
  start(run);
  vi.setSystemTime(Date.now() - 90_000);
  await elapse(90_499);
  expect(run).not.toHaveBeenCalled();
  await elapse(5);
  expect(run).toHaveBeenCalledTimes(2);
});

test('a blocked plan waits for Shanghai midnight without scanning every second', async () => {
  vi.setSystemTime(Date.parse('2026-12-29T15:59:45.000Z'));
  store.put('settings', 'model', { mode: 'chatgpt', providerId: 'fixture', modelId: 'fixture' });
  store.put('settings', 'model-budget', { dailyLiveRequests: 1, perTaskRequests: 12 });
  store.db.prepare('INSERT INTO calls(id,run_id,status,created_at,provider) VALUES(?,?,?,?,?)')
    .run('budget', 'spent', 'completed', iso(0), 'fixture');
  const routine = plan('budget', 500);
  await elapse(2000);
  expect(store.get<BotRoutine>('bot-routine', routine.id)?.lastError).toContain('预算');
  const list = vi.spyOn(store, 'list');
  await elapse(12_999);
  expect(list.mock.calls.filter(([kind]) => kind === 'bot-routine')).toHaveLength(0);
  expect(tasks.list()).toHaveLength(0);
  await elapse(1);
  expect(tasks.list().map(t => t.routineExecution?.scheduledAt)).toEqual([routine.nextRunAt]);
});

test('idle mail polling follows its own interval and a stale leftover schedule never runs the plan', async () => {
  workspace.enableConnectorTriggers({} as ConnectorService);
  const poll = vi.spyOn(workspace.mailTriggers!, 'poll').mockResolvedValue(undefined);
  const routine = plan('mail', 30_000);
  store.put('bot-routine', routine.id, { ...routine, trigger: { source: 'imap', mailbox: 'INBOX' } });
  await elapse(1000);
  expect(poll).toHaveBeenCalledTimes(1);
  const list = vi.spyOn(store, 'list');
  // Shift the fallback cadence so it cannot accidentally match the next mail deadline.
  await elapse(315);
  store.put('settings', 'runtime', { maxConcurrentRequests: 2 });
  await elapse(MAIL_POLL_INTERVAL_MS - 316);
  expect(list.mock.calls.filter(([kind]) => kind === 'bot-routine').length).toBeLessThan(10);
  expect(poll).toHaveBeenCalledTimes(1);
  await elapse(1);
  expect(poll).toHaveBeenCalledTimes(2);
  expect(tasks.list()).toHaveLength(0);
});

test('a due Issue check retries a busy connector slot and then sleeps until the next occurrence', async () => {
  workspace.enableConnectorTriggers({} as ConnectorService);
  const watcher = workspace.issueWatches!;
  const available = vi.spyOn(watcher, 'available').mockReturnValue(false);
  const check = vi.spyOn(watcher, 'check').mockImplementation(async (routine, accept) => {
    accept(routine, { issueId: 1, baseline: 'open', state: 'open', checkedAt: iso(0) });
  });
  const routine = workspace.createRoutine(botId, { name: '进展', prompt: '整理进展', intervalMinutes: 5, requestId: 'watch' });
  store.put('bot-routine', routine.id, { ...routine, nextRunAt: iso(450), issueWatch: { number: 'I8ABC' } });
  await elapse(450);
  expect(available).toHaveBeenCalledWith(routine.id);
  expect(check).not.toHaveBeenCalled();
  available.mockReturnValue(true);
  await elapse(1000);
  expect(check).toHaveBeenCalledTimes(1);
  await elapse(120_000);
  expect(check).toHaveBeenCalledTimes(1);
  expect(tasks.list()).toHaveLength(0);
});

test('a task settling after the post-admission scan wakes failure checks before the next scheduled run', async () => {
  const routine = workspace.createRoutine(botId, { name: '周报', prompt: '整理周报', intervalMinutes: 60, requestId: 'fail' });
  for (let attempt = 0; attempt < 3; attempt++) {
    const task = workspace.runRoutineNow(botId, routine.id, 'failure-' + attempt);
    await elapse(1200);
    tasks.finish(task.taskId, 'failed', undefined, 'offline');
    await elapse(1000);
  }
  const latest = store.get<BotRoutine>('bot-routine', routine.id);
  expect(latest?.paused).toBe(true);
  expect(latest?.lastError).toContain('连续 3 次');
});

test('after a restart overdue plans are admitted once automatically, without any new product event', async () => {
  const routine = plan('missed', 500);
  workspace.close();
  await elapse(600_000);
  workspace = new WorkspaceService(store, tasks, bots);
  await elapse(1000);
  expect(tasks.list().map(task => task.routineExecution?.scheduledAt)).toEqual([routine.nextRunAt]);
  await elapse(61_000);
  expect(tasks.list()).toHaveLength(1);
});
