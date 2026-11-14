import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
import type { BotRoutine } from '../../src/bots/workspace.js';

const rawDir = process.argv[2];
if (!rawDir) {
  console.error('seed-routine-failures.mts 需要传入临时目录路径');
  process.exit(2);
}
const dir = realpathSync(resolve(rawDir));
const inside = relative(realpathSync(tmpdir()), dir);
// Synthetic data must never land in the service's own directories or anywhere outside OS temp.
if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
  console.error('seed-routine-failures.mts 只能写入临时目录，不能写入用户数据目录');
  process.exit(2);
}

const app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
try {
  app.workspace.close();
  assert.equal(app.models.selection().mode, 'simulation');
  const bot = app.bots.create({ name: '晨报助手', purpose: '出项目晨报（合成）' }, 'seed-failures-bot').bot;
  const routine = app.workspace.createRoutine(bot.botId, {
    name: '项目晨报（合成）',
    prompt: '出今天的项目晨报',
    schedule: { kind: 'interval', intervalMinutes: 60 },
    requestId: 'seed-failures',
  });
  const taskIds: string[] = [];
  // Synthetic failures: real runRoutineNow admissions settled manually via tasks.finish('failed'), not actual provider failures.
  for (const n of [1, 2, 3]) {
    const run = app.workspace.runRoutineNow(bot.botId, routine.id, `seed-failure-${n}`);
    app.tasks.finish(run.taskId, 'failed', undefined, '合成：资料来源无法读取');
    taskIds.push(run.taskId);
  }
  const beforeTick = app.store.get<BotRoutine>('bot-routine', routine.id)!;
  app.workspace.tick(Date.parse(beforeTick.nextRunAt!) + 1);
  const pausedRoutine = app.store.get<BotRoutine>('bot-routine', routine.id)!;
  assert.equal(pausedRoutine.paused, true);
  assert.equal(pausedRoutine.lastTaskId, taskIds[2]);
  assert.equal(pausedRoutine.revision, 2);
  assert(pausedRoutine.lastError?.includes('连续 3 次没有完成'), 'Expected consecutive-failure pause reason');
  for (const id of taskIds) {
    const task = app.tasks.get(id);
    assert.equal(task.botId, bot.botId);
    assert.equal(task.status, 'failed');
    assert.equal(task.routineExecution?.routineId, routine.id);
    assert.equal(task.routineExecution?.revision, 1);
  }

  // Synthetic budget-wait note: Faux never exhausts live budget, so lastError is written as a manual fixture (not real budget exhaustion).
  const waiting = app.workspace.createRoutine(bot.botId, {
    name: '周报（合成）',
    prompt: '出本周周报',
    schedule: { kind: 'interval', intervalMinutes: 60 },
    requestId: 'seed-waiting',
  });
  const waitingBefore = app.store.get<BotRoutine>('bot-routine', waiting.id)!;
  app.store.put('bot-routine', waiting.id, { ...waitingBefore, lastError: '等待每日模型预算恢复' });
  const waitingRoutine = app.store.get<BotRoutine>('bot-routine', waiting.id)!;
  assert.equal(waitingRoutine.paused, false);
  assert.equal(waitingRoutine.lastError, '等待每日模型预算恢复');

  console.log(JSON.stringify({
    bot: bot.botId,
    botName: bot.name,
    routine: pausedRoutine.id,
    paused: pausedRoutine.paused,
    pausedRoutine: {
      id: pausedRoutine.id,
      name: pausedRoutine.name,
      paused: pausedRoutine.paused,
      revision: pausedRoutine.revision,
      lastTaskId: pausedRoutine.lastTaskId,
      lastError: pausedRoutine.lastError,
    },
    waitingRoutine: {
      id: waitingRoutine.id,
      name: waitingRoutine.name,
      paused: waitingRoutine.paused,
      revision: waitingRoutine.revision,
      lastError: waitingRoutine.lastError,
    },
    taskIds,
    synthetic: { failures: 'manual-finish', budgetWait: 'manual-lastError' },
  }));
} finally {
  await app.close();
}
