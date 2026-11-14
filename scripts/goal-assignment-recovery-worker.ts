import { openApplication } from '../src/app/bootstrap.js';

const [mode, dataDir, kind, expectedTaskId] = process.argv.slice(2);
if (mode !== 'seed' && mode !== 'recover') throw new Error('Expected seed or recover');
if (kind !== 'scheduled' && kind !== 'manual' && kind !== 'projection') throw new Error('Expected an assignment boundary');
const keepAlive = setInterval(() => {}, 1000);
let goalId = '';
let routineId = '';
let botId = '';
function boundary(taskId: string) {
  process.send?.({ event: 'boundary', taskId, goalId, routineId, botId });
  process.kill(process.pid, 'SIGSTOP');
}
const app = await openApplication({
  dataDir,
  delayMs: 1,
  testSimulation: true,
  testHooks: mode !== 'seed' ? {} : kind === 'scheduled' ? { afterRoutineAdmission: boundary }
    : kind === 'projection' ? { beforeProjection: boundary } : {},
});
try {
  const bot = app.bots.create({ name: '归属恢复助手', purpose: '核对目标历史' }, 'bot').bot;
  botId = bot.botId;
  const input = {
    botId, title: '原目标', doneWhen: '用户确认', deliverable: '报告', nextStep: '整理第一期', sourceTaskId: 'synthetic-source',
  };
  const first = app.goals.create(input, 'first');
  goalId = first.goalId;
  const plan = app.workspace.createRoutine(botId, {
    name: '报告计划', prompt: '整理本期报告', intervalMinutes: 60, requestId: 'plan',
  });
  routineId = plan.id;
  if (mode === 'seed') {
    app.goals.link(goalId, first.revision, routineId, true);
    if (kind === 'scheduled') app.workspace.tick(Date.parse(plan.nextRunAt!));
    else {
      const task = app.workspace.runRoutineNow(botId, routineId, 'run');
      if (kind === 'manual') boundary(task.taskId);
    }
    await new Promise<void>(() => {});
  } else {
    const original = app.tasks.get(expectedTaskId);
    const current = app.goals.get(goalId);
    app.goals.link(goalId, current.revision, routineId, false);
    const second = app.goals.create({ ...input, title: '接管后的新目标' }, 'second');
    const linked = app.goals.link(second.goalId, second.revision, routineId, true);
    await app.waitForTask(original.taskId);
    const replay = kind === 'scheduled' ? original : app.workspace.runRoutineNow(botId, routineId, 'run');
    app.workspace.tick();
    app.workspace.tick();
    const next = app.workspace.runRoutineNow(botId, routineId, 'next');
    await app.waitForTask(next.taskId);
    const evidence = {
      event: 'recovered', original: app.tasks.get(original.taskId), next: app.tasks.get(next.taskId),
      replayTaskId: replay.taskId, tasks: app.tasks.list(botId).map(task => task.taskId),
      firstProgress: app.goals.progress(goalId), secondProgress: app.goals.progress(second.goalId),
      secondGoal: { goalId: linked.goalId, revision: linked.revision }, liveRequests: app.metrics().liveRequests,
      messages: [original, next].map(task => ({
        users: app.tasks.chat(botId).filter(message => message.taskId === task.taskId && message.role === 'user').length,
        replies: app.tasks.chat(botId).filter(message => message.taskId === task.taskId && message.role === 'assistant').length,
      })),
    };
    await app.close();
    process.send?.(evidence);
    process.disconnect?.();
  }
} finally {
  clearInterval(keepAlive);
}
