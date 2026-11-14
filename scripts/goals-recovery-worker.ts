import { openApplication } from '../src/app/bootstrap.js';
import { AppError } from '../src/contracts/domain.js';
import type { BotRoutine } from '../src/bots/workspace.js';

const [mode, dataDir, point] = process.argv.slice(2);
if (mode !== 'seed' && mode !== 'recover') throw new Error('Expected seed or recover');
if (point !== 'link' && point !== 'pause' && point !== 'resume') throw new Error('Expected link, pause or resume boundary');
const keepAlive = setInterval(() => {}, 1000);
const app = await openApplication({ dataDir, testSimulation: true });

function send(value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send) return reject(new Error('Goal worker requires IPC'));
    process.send(value, undefined, undefined, error => error ? reject(error) : resolve());
  });
}

try {
  const bot = app.bots.create({ name: '恢复演练助手', purpose: '离线检查目标与计划的关系' }, 'goal-drill-bot').bot;
  const input = {
    botId: bot.botId, title: '持续检查变化', doneWhen: '用户说停', deliverable: '每周摘要', nextStep: '整理第一期',
    sourceTaskId: 'synthetic-goal-source',
  };
  const goal = app.goals.create(input, 'goal-drill');
  const routineInput = { name: '周报', prompt: '整理本周变化', intervalMinutes: 60, requestId: 'goal-drill-plan' };
  const plan = app.workspace.createRoutine(bot.botId, routineInput);
  if (mode === 'seed') {
    if (point === 'link') {
      app.goals.act(goal.goalId, 1, 'pause');
      app.goals.link(goal.goalId, 2, plan.id, true);
    } else {
      app.goals.link(goal.goalId, 1, plan.id, true);
      app.goals.act(goal.goalId, 2, 'pause');
      if (point === 'resume') app.goals.act(goal.goalId, 3, 'resume');
    }
    // These calls returned after COMMIT: freeze before another host tick or the caller's acknowledgement can run.
    await send({ event: 'boundary', goalId: goal.goalId, routineId: plan.id, botId: bot.botId });
    process.kill(process.pid, 'SIGSTOP');
    await new Promise<void>(() => {});
  } else {
    const before = app.goals.get(goal.goalId);
    const planBefore = app.store.get<BotRoutine>('bot-routine', plan.id);
    const after = app.store.latestEventSeq();
    // Replayed creation requests must return the same records; stale link/action retries must not apply twice.
    const replayGoal = app.goals.create(input, 'goal-drill');
    const replayPlan = app.workspace.createRoutine(bot.botId, routineInput);
    let retryStatus: number | undefined;
    try {
      if (point === 'link') app.goals.link(goal.goalId, 2, plan.id, true);
      else app.goals.act(goal.goalId, point === 'pause' ? 2 : 3, point);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      retryStatus = error.statusCode;
    }
    let manualRunStatus: number | undefined;
    if (point !== 'resume') {
      try {
        app.workspace.runRoutineNow(bot.botId, plan.id, 'after-paused-goal-recovery');
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        manualRunStatus = error.statusCode;
      }
    }
    const evidence = {
      event: 'recovered', before, planBefore, goal: app.goals.get(goal.goalId),
      plan: app.store.get<BotRoutine>('bot-routine', plan.id), replayGoalId: replayGoal.goalId, replayRoutineId: replayPlan.id,
      goalCount: app.goals.list().length, planCount: app.workspace.details(bot.botId).routines.length,
      retryStatus, manualRunStatus, events: app.store.eventsAfter(after), tasks: app.tasks.list().length,
      outbox: app.store.db.prepare('SELECT COUNT(*) AS count FROM outbox').get(),
    };
    await app.close();
    await send(evidence);
    process.disconnect?.();
  }
} finally {
  clearInterval(keepAlive);
}
