import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { WorkspaceService, type BotRoutine } from '../src/bots/workspace.js';
import { PREVIOUS_STILL_RUNNING } from '../src/routines/schedule.js';
import { RoutineEntry } from '../web/src/BotDetails';

// Review 2026-10-27 (H2, PM decision): a command card can now wait up to 7 days, and a run waiting on it stays running;
// a scheduled plan must not start the next occurrence beside it, or an hourly plan piles up a card every hour.
const fixtures: { dir: string; store: ProductStore; workspace: WorkspaceService }[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.workspace.close();
    f.store.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

const HOUR = 3_600_000;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-routine-overlap-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const workspace = new WorkspaceService(store, tasks, bots);
  workspace.close();
  fixtures.push({ dir, store, workspace });
  const bot = bots.create({ name: '巡检助手', purpose: '每小时看一次磁盘' }, 'bot').bot;
  const runs = () => tasks.list(bot.botId).filter(t => t.origin === 'routine');
  const routine = (id: string) => store.get<BotRoutine>('bot-routine', id)!;
  return { store, tasks, workspace, bot, runs, routine };
}

test.each(['running', 'stopping'])('an hourly plan skips a due time while its run is %s, then resumes on schedule', state => {
  const f = setup();
  const created = f.workspace.createRoutine(f.bot.botId, {
    name: '磁盘巡检', prompt: '看一下磁盘', schedule: { kind: 'interval', intervalMinutes: 60 }, requestId: 'r1',
  });
  const firstDue = Date.parse(created.nextRunAt!);
  f.workspace.tick(firstDue);
  expect(f.runs()).toHaveLength(1);
  const first = f.runs()[0];
  // The run is parked on a confirmation card: its task stays running.
  f.tasks.patch(first.taskId, { status: 'running' });
  if (state === 'stopping') f.tasks.requestCancel(first.taskId);

  const secondDue = Date.parse(f.routine(created.id).nextRunAt!);
  f.workspace.tick(secondDue);
  const skipped = f.routine(created.id);
  expect(f.runs()).toHaveLength(1);
  expect(skipped.lastError).toBe(PREVIOUS_STILL_RUNNING);
  expect(skipped.lastTaskId).toBe(first.taskId);
  expect(skipped.paused).toBeFalsy();
  expect(Date.parse(skipped.nextRunAt!)).toBeGreaterThanOrEqual(secondDue + HOUR);

  if (state === 'stopping') f.tasks.settleCancel(first.taskId);
  else f.tasks.finish(first.taskId, 'succeeded', '磁盘正常');
  // Once the run has ended the note is stale: the next tick, due or not, clears it.
  f.workspace.tick(Date.parse(skipped.nextRunAt!) - 1);
  expect(f.runs()).toHaveLength(1);
  expect(f.routine(created.id).lastError).toBeUndefined();
  f.workspace.tick(Date.parse(skipped.nextRunAt!));
  expect(f.runs()).toHaveLength(2);
  const resumed = f.routine(created.id);
  expect(resumed.lastError).toBeUndefined();
  expect(resumed.lastTaskId).not.toBe(first.taskId);
});

test('a pending stop blocks a second admission only for that plan and only until cancellation settles', () => {
  const f = setup();
  const plan = (requestId: string) => f.workspace.createRoutine(f.bot.botId, {
    name: '磁盘巡检', prompt: '检查磁盘', intervalMinutes: 60, requestId,
  });
  const first = plan('first');
  const sibling = plan('sibling');
  const run = (id: string, requestId: string) => f.workspace.runRoutineNow(f.bot.botId, id, requestId);
  const stopping = run(first.id, 'start');
  f.tasks.requestCancel(stopping.taskId);
  expect(f.tasks.get(stopping.taskId)).toMatchObject({ status: 'cancelled', cancellationPending: true });
  expect(run(first.id, 'start').taskId).toBe(stopping.taskId);
  expect(() => run(first.id, 'retry')).toThrow('还没结束');
  expect(run(sibling.id, 'other').routineExecution?.routineId).toBe(sibling.id);
  expect(f.runs()).toHaveLength(2);
  f.tasks.settleCancel(stopping.taskId);
  expect(run(first.id, 'retry').taskId).not.toBe(stopping.taskId);
  expect(f.routine(first.id)).toMatchObject({ nextRunAt: first.nextRunAt, revision: first.revision, paused: false });
});

test('a one-time plan due while its last run is still going pauses instead of running beside it', () => {
  const f = setup();
  const at = new Date(Date.now() + HOUR).toISOString();
  const created = f.workspace.createRoutine(f.bot.botId, {
    name: '一次巡检', prompt: '看一下磁盘', schedule: { kind: 'once', at }, requestId: 'r2',
  });
  const busy = f.tasks.send(f.bot.botId, '上一次', 'busy', { origin: 'routine' });
  f.tasks.patch(busy.taskId, { status: 'running' });
  f.store.put('bot-routine', created.id, { ...f.routine(created.id), lastTaskId: busy.taskId });
  f.workspace.tick(Date.parse(at));
  const after = f.routine(created.id);
  expect(f.runs()).toHaveLength(1);
  expect(after).toMatchObject({ paused: true, lastError: PREVIOUS_STILL_RUNNING, lastTaskId: busy.taskId });
});

const lastTask = (status: 'running' | 'failed') => ({
  taskId: 't', runId: 't', botId: 'b', revision: 1, prompt: '看一下磁盘', history: [], phase: '', status, maxRequests: 12,
  delayMs: 0, createdAt: '2026-10-27T10:00:00Z', updatedAt: '2026-10-27T10:00:30Z',
  botSnapshot: { botId: 'b', ownerId: 'o', name: 'B', purpose: '', profileVersion: 1, status: 'active' as const, pinned: false,
    hidden: false, isMain: false, color: '#000', createdAt: '2026-10-26T10:00:00Z', updatedAt: '2026-10-26T10:00:00Z' },
});
const row = (paused: boolean, status: 'running' | 'failed') => renderToStaticMarkup(createElement(RoutineEntry, {
  routine: {
    id: 'r1', name: '磁盘巡检', prompt: '看一下磁盘', paused, revision: 1, scheduleLabel: '每 60 分钟', lastTaskId: 't',
    lastError: PREVIOUS_STILL_RUNNING,
  },
  lastTask: lastTask(status), disabled: false, onToggle() {}, onEdit() {}, onDelete() {},
}));

test('the skip note says where to stop the run that is still going', () => {
  expect(PREVIOUS_STILL_RUNNING).toBe('上一次运行还没结束（可能在等你确认命令），这次到点没有运行；可以在聊天里停止上一次运行');
});

test('the plan row shows the skip only while the last run is still going', () => {
  const going = row(false, 'running');
  expect(going).toContain(PREVIOUS_STILL_RUNNING);
  expect(going).not.toContain('上次运行未完成');
  const failed = row(false, 'failed');
  expect(failed).not.toContain(PREVIOUS_STILL_RUNNING);
  expect(failed).toContain('上次运行未完成');
});

test('a plan row distinguishes a pending stop from a settled cancellation', () => {
  const render = (cancellationPending: boolean) => renderToStaticMarkup(createElement(RoutineEntry, {
    routine: { id: 'r', name: '巡检', prompt: '检查', paused: false, lastTaskId: 't' },
    lastTask: { ...lastTask('running'), status: 'cancelled', cancellationPending },
    disabled: false, onToggle() {}, onEdit() {}, onDelete() {},
  }));
  expect(render(true)).toContain('正在停止');
  expect(render(true)).not.toContain('已停止');
  expect(render(false)).toContain('已停止');
});

test('a plan paused by a skip says how to bring it back', () => {
  expect(row(true, 'running')).toContain(`${PREVIOUS_STILL_RUNNING}；修改时间后可以恢复`);
});
