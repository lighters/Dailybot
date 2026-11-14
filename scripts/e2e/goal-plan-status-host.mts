import { openApplication } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';
import type { BotRoutine } from '../../src/bots/workspace.js';
const dataDir = process.argv[2];
if (!dataDir)
  throw new Error('Expected a separate temporary data directory');
const app = await openApplication({ dataDir, delayMs: 1, testSimulation: true });
const bot = app.bots.create({ name: '目标计划验收助手', purpose: '只使用本次合成状态' }, 'goal-plan-status-bot').bot;
const goal = app.goals.create({ botId: bot.botId, title: '合成目标的计划时间', doneWhen: '用户确认',
  deliverable: '一页纸', nextStep: '第一期', sourceTaskId: 'synthetic-source' }, 'goal-plan-status-goal');
const DAY_MS = 86400000;
const original = new Date(Date.now() + DAY_MS).toISOString();
const plan = app.workspace.createRoutine(bot.botId, { name: '下次继续跟进', prompt: '处理合成资料',
  schedule: { kind: 'once', at: original }, requestId: 'goal-plan-status-future' });
const linked = app.goals.link(goal.goalId, goal.revision, plan.id, true);
const paused = app.workspace.createRoutine(bot.botId, { name: '暂停原因示例', prompt: '只用于合成状态',
  intervalMinutes: 1440, requestId: 'goal-plan-status-paused' });
app.workspace.setRoutine(bot.botId, paused.id, true);
const record = app.store.get<BotRoutine>('bot-routine', paused.id)!;
app.store.put('bot-routine', paused.id, { ...record, lastError: '合成计划已暂停，请先核对资料' });
const server = await createHttpServer(app);
server.get('/__e2e/goal-plans', async () => ({ botId: bot.botId, goalId: linked.goalId, planId: plan.id,
  pausedId: paused.id, original, synthetic: true }));
server.post('/__e2e/goal-plans/advance', async () => {
  const current = app.store.get<BotRoutine>('bot-routine', plan.id)!;
  const next = new Date(Date.now() + 2 * DAY_MS).toISOString();
  const updated = app.workspace.updateRoutine(bot.botId, plan.id, { schedule: { kind: 'once', at: next } }, current.revision);
  return { nextRunAt: updated.nextRunAt };
});
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT ?? '4391') });
const close = async () => {
  await server.close();
  await app.close();
};
process.once('SIGTERM', () => {
  void close();
});
process.once('SIGINT', () => {
  void close();
});
