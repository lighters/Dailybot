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

test('an hourly plan whose run waits on a command card skips the next due time, then runs once that run ends', () => {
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

  const secondDue = Date.parse(f.routine(created.id).nextRunAt!);
  f.workspace.tick(secondDue);
  const skipped = f.routine(created.id);
  expect(f.runs()).toHaveLength(1);
  expect(skipped.lastError).toBe(PREVIOUS_STILL_RUNNING);
  expect(skipped.lastTaskId).toBe(first.taskId);
  expect(skipped.paused).toBeFalsy();
  expect(Date.parse(skipped.nextRunAt!)).toBeGreaterThanOrEqual(secondDue + HOUR);

  f.tasks.finish(first.taskId, 'succeeded', '磁盘正常');
  f.workspace.tick(Date.parse(skipped.nextRunAt!));
  expect(f.runs()).toHaveLength(2);
  const resumed = f.routine(created.id);
  expect(resumed.lastError).toBeUndefined();
  expect(resumed.lastTaskId).not.toBe(first.taskId);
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

test('the plan row says the due time was skipped, not that the last run failed', () => {
  const routine = {
    id: 'r1', name: '磁盘巡检', prompt: '看一下磁盘', paused: false, revision: 1, scheduleLabel: '每 60 分钟',
    lastError: PREVIOUS_STILL_RUNNING,
  };
  const html = renderToStaticMarkup(createElement(RoutineEntry, { routine, disabled: false, onToggle() {}, onEdit() {}, onDelete() {} }));
  expect(html).toContain(PREVIOUS_STILL_RUNNING);
  expect(html).not.toContain('上次运行未完成');
});
