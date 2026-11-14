import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';
const app = await openApplication({ dataDir: resolve(process.argv[2]), testSimulation: true });
assert.equal(app.models.selection().mode, 'simulation');
app.workspace.close();
await app.dispatcher.close();
const daily = app.bots.list().find(bot => bot.isMain);
const bot = app.bots.create({ name: '合成计划结果作者', purpose: '只核对计划结果读取事实' }, 'inbox-audit').bot;
let version = 0;
let plan = app.workspace.createRoutine(bot.botId, {
  name: '合成计划尚未运行', prompt: '整理一条合成状态', intervalMinutes: 60, requestId: 'inbox-audit-plan',
});
function settle() {
  const task = app.workspace.runRoutineNow(bot.botId, plan.id, `inbox-audit-${version}`);
  app.tasks.finish(task.taskId, 'succeeded', `合成持久计划结果第${version}条，未调用模型。`);
  return task.taskId;
}
const server = await createHttpServer(app);
const facts = () => ({ version, items: app.notifications.inbox(), upcoming: app.workspace.upcomingPlans(),
  tasks: app.tasks.list(bot.botId).map(task => ({ taskId: task.taskId, status: task.status })),
  metrics: app.metrics() });
server.get('/__fixture/seed', async () => ({ synthetic: true, dailyId: daily!.botId, botId: bot.botId, ...facts() }));
server.get('/__fixture/audit', async () => ({ synthetic: true, ...facts() }));
server.post('/__fixture/advance', async () => {
  version++;
  plan = app.workspace.updateRoutine(bot.botId, plan.id, {
    name: `合成计划第${version}版`, schedule: { kind: 'interval', intervalMinutes: version * 60 },
  }, plan.revision);
  settle();
  return { synthetic: true, ...facts() };
});
await server.listen({ host: '127.0.0.1', port: 0 });
const address = server.server.address();
assert(address && typeof address === 'object');
console.log(JSON.stringify({ synthetic: true, port: address.port }));
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (closing) return;
  closing = true;
  void server.close().then(() => app.close());
});
