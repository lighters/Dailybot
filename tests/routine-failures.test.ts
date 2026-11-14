import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { BotRoutine } from '../src/bots/workspace.js';

// A plan that fails every time (a source gone, a skill that no longer fits) should not keep failing, notifying and
// spending budget on schedule: after three failures in a row it pauses and says why, as Cue's scheduled tasks do.
let dir: string;
let app: Application | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('连续 3 次没有完成的计划自动暂停并写明原因；恢复后重新计数', async () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-routine-failures-'));
  // Runs never start on their own here; each is settled by hand.
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  const bot = app.bots.create({ name: '晨报助手', purpose: '出晨报' }, 'bot').bot;
  const routine = app.workspace.createRoutine(bot.botId, {
    name: '项目晨报', prompt: '出今天的项目晨报', schedule: { kind: 'interval', intervalMinutes: 60 }, requestId: 'r1',
  });
  const stored = () => app!.store.get<BotRoutine>('bot-routine', routine.id)!;
  const fail = (n: number) => {
    const run = app!.workspace.runRoutineNow(bot.botId, routine.id, `fail-${n}`);
    app!.tasks.finish(run.taskId, 'failed', undefined, '合成失败');
  };
  fail(1);
  fail(2);
  app.workspace.tick(Date.parse(stored().nextRunAt!) + 1);
  // Two failures: the scheduled run still starts.
  const third = stored().lastTaskId!;
  expect(app.tasks.get(third).routineExecution?.manual).toBeUndefined();
  app.tasks.finish(third, 'failed', undefined, '合成失败');

  // The next tick pauses it at once, not only when the next run falls due (a day later for a daily plan).
  app.workspace.tick(Date.parse(stored().nextRunAt!) - 60_000);
  expect(stored()).toMatchObject({ paused: true, lastTaskId: third });
  expect(stored().lastError).toContain('连续 3 次没有完成');

  app.workspace.setRoutine(bot.botId, routine.id, false);
  // Resuming starts afresh: the old reason no longer describes the plan.
  expect(stored().lastError).toBeUndefined();
  app.workspace.tick(Date.parse(stored().nextRunAt!) + 1);
  expect(stored().paused).toBe(false);
  expect(stored().lastTaskId).not.toBe(third);
});

test('中间有一次成功、或被取消的运行，不算连续失败', async () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-routine-failures-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  const bot = app.bots.create({ name: '晨报助手', purpose: '出晨报' }, 'bot').bot;
  const routine = app.workspace.createRoutine(bot.botId, {
    name: '项目晨报', prompt: '出今天的项目晨报', schedule: { kind: 'interval', intervalMinutes: 60 }, requestId: 'r1',
  });
  const run = (key: string, status: 'failed' | 'succeeded' | 'cancelled') => {
    const task = app!.workspace.runRoutineNow(bot.botId, routine.id, key);
    app!.tasks.finish(task.taskId, status, status === 'succeeded' ? '晨报' : undefined, status === 'failed' ? '合成失败' : undefined);
  };
  run('a', 'failed');
  run('b', 'succeeded');
  run('c', 'failed');
  run('d', 'cancelled');
  run('e', 'failed');
  const routineNow = app.store.get<BotRoutine>('bot-routine', routine.id)!;
  app.workspace.tick(Date.parse(routineNow.nextRunAt!) + 1);
  expect(app.store.get<BotRoutine>('bot-routine', routine.id)!.paused).toBe(false);
});

test('成功但回复为空也算没完成；修改计划后重新计数', async () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-routine-failures-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  const bot = app.bots.create({ name: '晨报助手', purpose: '出晨报' }, 'bot').bot;
  const routine = app.workspace.createRoutine(bot.botId, {
    name: '项目晨报', prompt: '出今天的项目晨报', schedule: { kind: 'interval', intervalMinutes: 60 }, requestId: 'r1',
  });
  const stored = () => app!.store.get<BotRoutine>('bot-routine', routine.id)!;
  const empty = (key: string) => {
    const task = app!.workspace.runRoutineNow(bot.botId, routine.id, key);
    app!.tasks.finish(task.taskId, 'succeeded', '   ');
  };
  empty('a');
  empty('b');
  empty('c');
  app.workspace.updateRoutine(bot.botId, routine.id, { prompt: '出今天的项目晨报，只写变化' }, stored().revision);
  app.workspace.tick(Date.parse(stored().nextRunAt!) + 1);
  expect(stored().paused).toBe(false);
  // The scheduled run that started after the edit, then two more: three at the new revision.
  app.tasks.finish(stored().lastTaskId!, 'succeeded', '  ');
  empty('d');
  empty('e');
  app.workspace.tick(Date.parse(stored().nextRunAt!) + 1);
  expect(stored()).toMatchObject({ paused: true });
});

test('已归档助手的计划不因连续失败被自动暂停（它本来就不运行）', async () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-routine-failures-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  const bot = app.bots.create({ name: '晨报助手', purpose: '出晨报' }, 'bot').bot;
  const routine = app.workspace.createRoutine(bot.botId, {
    name: '项目晨报', prompt: '出今天的项目晨报', schedule: { kind: 'interval', intervalMinutes: 60 }, requestId: 'r1',
  });
  for (const key of ['a', 'b', 'c']) {
    const run = app.workspace.runRoutineNow(bot.botId, routine.id, key);
    app.tasks.finish(run.taskId, 'failed', undefined, '合成失败');
  }
  app.bots.finishArchive(bot.botId);
  const before = app.store.get<BotRoutine>('bot-routine', routine.id)!;
  app.workspace.tick(Date.now());
  expect(app.store.get<BotRoutine>('bot-routine', routine.id)).toMatchObject({ paused: false, revision: before.revision });
});
