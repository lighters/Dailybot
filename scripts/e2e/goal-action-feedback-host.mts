import { openApplication } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';
const app = await openApplication({ dataDir: process.argv[2], delayMs: 1, testSimulation: true });
const seeds: {
  letter: string;
  botId: string;
  goalId: string;
  revision: number;
  planId: string;
}[] = [];
const DAY_MS = 86400000;
for (const letter of ['A', 'B']) {
  const bot = app.bots.create({ name: `边界助手 ${letter}`, purpose: '只用合成状态' }, `late-bot-${letter}`).bot;
  const goal = app.goals.create({ botId: bot.botId, title: `边界目标 ${letter}`, doneWhen: '用户确认',
    deliverable: '一页纸', nextStep: '第一期', sourceTaskId: 'synthetic-source' }, `late-goal-${letter}`);
  const plan = app.workspace.createRoutine(bot.botId, { name: `边界计划 ${letter}`, prompt: '合成资料',
    schedule: { kind: 'once', at: new Date(Date.now() + DAY_MS).toISOString() }, requestId: `late-plan-${letter}` });
  const linked = app.goals.link(goal.goalId, goal.revision, plan.id, true);
  seeds.push({ letter, botId: bot.botId, goalId: linked.goalId, revision: linked.revision, planId: plan.id });
}
const server = await createHttpServer(app);
server.get('/__e2e/action-seeds', async () => ({ synthetic: true, seeds }));
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT) });
let closing = false;
const close = async () => {
  if (closing)
    return;
  closing = true;
  await server.close();
  await app.close();
};
process.on('SIGTERM', () => {
  void close();
});
process.on('SIGINT', () => {
  void close();
});
