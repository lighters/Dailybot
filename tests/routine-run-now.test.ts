import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { RoutineSchedule } from '../src/routines/schedule.js';

// A new plan's output can be seen now, without waiting for its time and without moving its schedule.
let dir: string;
let app: Application | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const SCHEDULE: RoutineSchedule = { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], times: ['09:00'] };

async function setup(delayMs = 1) {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-run-now-'));
  app = await openApplication({ dataDir: dir, delayMs, testSimulation: true });
  const bot = app.bots.create({ name: '晨报助手', purpose: '出晨报' }, 'bot').bot;
  const routine = app.workspace.createRoutine(bot.botId, {
    name: '项目晨报', prompt: '出今天的项目晨报', schedule: SCHEDULE, requestId: 'r1',
  });
  return { app, bot, routine };
}

test('运行一次：马上按计划执行一次，计划时间不变，结果算作最近一次运行', async () => {
  const { app, bot, routine } = await setup();
  const before = app.workspace.details(bot.botId).routines.find(r => r.id === routine.id)!;
  const task = app.workspace.runRoutineNow(bot.botId, routine.id, 'now-1');
  expect(task).toMatchObject({ origin: 'routine', prompt: '出今天的项目晨报' });
  expect(task.routineExecution).toMatchObject({ routineId: routine.id, routineName: '项目晨报', manual: true });
  expect(app.workspace.runRoutineNow(bot.botId, routine.id, 'now-1').taskId).toBe(task.taskId);
  await app.waitForTask(task.taskId, 10_000);
  expect(app.tasks.get(task.taskId).status).toBe('succeeded');
  const after = app.workspace.details(bot.botId).routines.find(r => r.id === routine.id)!;
  expect(after.nextRunAt).toBe(before.nextRunAt);
  expect(after.lastTaskId).toBe(task.taskId);
  expect(after.revision).toBe(before.revision);
});

test('暂停的计划也能运行一次；已删除或助手已归档时拒绝', async () => {
  const { app, bot, routine } = await setup();
  app.workspace.setRoutine(bot.botId, routine.id, true);
  const task = app.workspace.runRoutineNow(bot.botId, routine.id, 'now-paused');
  expect(task.routineExecution?.manual).toBe(true);
  expect(app.workspace.details(bot.botId).routines.find(r => r.id === routine.id)?.paused).toBe(true);
  const once = app.workspace.createRoutine(bot.botId, {
    name: '提醒一次', prompt: '提醒我交周报', schedule: { kind: 'once', at: new Date(Date.now() + 3_600_000).toISOString() },
    requestId: 'r-once',
  });
  expect(() => app.workspace.runRoutineNow(bot.botId, once.id, 'now-once')).toThrow('一次性计划');
  app.bots.finishArchive(bot.botId);
  expect(() => app.workspace.runRoutineNow(bot.botId, routine.id, 'now-archived')).toThrow('请先恢复归档 Bot');
});

test('接口：POST /api/bots/:id/routines/:routineId/run 返回 202 和任务', async () => {
  const { app, bot, routine } = await setup();
  const server = await createHttpServer(app);
  try {
    const response = await server.inject({
      method: 'POST', url: `/api/bots/${bot.botId}/routines/${routine.id}/run`, payload: { requestId: 'http-1' },
    });
    expect(response.statusCode).toBe(202);
    expect(response.json().routineExecution.manual).toBe(true);
    const missing = await server.inject({
      method: 'POST', url: `/api/bots/${bot.botId}/routines/nope/run`, payload: { requestId: 'http-2' },
    });
    expect(missing.statusCode).toBe(404);
  } finally {
    await server.close();
  }
});

test('聊天里手动运行写“手动运行 · 计划名”和运行时间，定时运行照旧', async () => {
  const { scheduledExecutionLabel } = await import('../web/src/task-outcome');
  const { RoutineExecution } = await import('../web/src/task-outcome');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { app, bot, routine } = await setup();
  const manual = app.workspace.runRoutineNow(bot.botId, routine.id, 'label-1');
  expect(scheduledExecutionLabel(manual)).toBe('手动运行 · 项目晨报');
  expect(renderToStaticMarkup(createElement(RoutineExecution, { task: manual }))).toContain('运行于');
  const scheduled = { ...manual, routineExecution: { ...manual.routineExecution!, manual: undefined } };
  expect(scheduledExecutionLabel(scheduled)).toBe('定时任务 · 项目晨报');
});

test('上一次运行还没结束时拒绝再运行；同一个请求重试拿回原来的任务', async () => {
  const { app, bot, routine } = await setup(60_000);
  const first = app.workspace.runRoutineNow(bot.botId, routine.id, 'busy-1');
  expect(['queued', 'running']).toContain(app.tasks.get(first.taskId).status);
  expect(() => app.workspace.runRoutineNow(bot.botId, routine.id, 'busy-2')).toThrow('还没结束');
  expect(app.workspace.runRoutineNow(bot.botId, routine.id, 'busy-1').taskId).toBe(first.taskId);
});

test('计划页的更早运行：不重复最近一次，新的在前，写明手动或定时', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { RoutineRuns } = await import('../web/src/BotDetails');
  const { app, bot, routine } = await setup(60_000);
  const manual = app.workspace.runRoutineNow(bot.botId, routine.id, 'runs-1');
  const one = renderToStaticMarkup(createElement(RoutineRuns, { routineId: routine.id, latestTaskId: manual.taskId, tasks: [manual] }));
  expect(one).toBe('');
  const scheduled = {
    ...manual, taskId: 'scheduled', createdAt: '2020-01-01T01:00:00.000Z',
    routineExecution: { ...manual.routineExecution!, manual: undefined, scheduledAt: '2020-01-01T01:00:00.000Z' },
  };
  const older = { ...scheduled, taskId: 'older', createdAt: '2019-12-31T01:00:00.000Z',
    routineExecution: { ...scheduled.routineExecution, manual: true as const } };
  const html = renderToStaticMarkup(createElement(RoutineRuns, {
    routineId: routine.id, latestTaskId: manual.taskId, tasks: [older, scheduled, manual],
  }));
  expect(html).toContain('更早的运行（最近 2 次）');
  expect(html.indexOf('定时')).toBeLessThan(html.indexOf('手动'));
});

test('“有变化才提醒”的对比基准：最近一次还没结束时，用这个计划最近一次成功的结果', async () => {
  const { app, bot } = await setup(60_000);
  const watching = app.workspace.createRoutine(bot.botId, {
    name: '盯价格', prompt: '看看价格有没有变化', schedule: SCHEDULE, requestId: 'watch', notifyOnlyOnChange: true,
  });
  const older = app.workspace.runRoutineNow(bot.botId, watching.id, 'watch-0');
  app.tasks.finish(older.taskId, 'succeeded', '价格 90');
  const done = app.workspace.runRoutineNow(bot.botId, watching.id, 'watch-1');
  app.tasks.finish(done.taskId, 'succeeded', '价格 100');
  const running = app.workspace.runRoutineNow(bot.botId, watching.id, 'watch-2');
  expect(['queued', 'running']).toContain(app.tasks.get(running.taskId).status);
  // The next run, scheduled or not, compares against 价格 100 rather than having no baseline.
  const next = app.tasks.send(bot.botId, '看看价格有没有变化', 'watch-next', {
    origin: 'routine',
    routineExecution: { routineId: watching.id, routineName: '盯价格', scheduledAt: new Date().toISOString(), revision: 1, onlyChanges: true },
  });
  expect(next.previousRun).toEqual({ taskId: done.taskId, response: '价格 100' });
});
