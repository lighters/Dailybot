import { openWorkApplication } from '../src/app/work-application.js';
const [mode, dataDir] = process.argv.slice(2);
let pauseSecond = false;
if (mode === 'seed') setInterval(() => {}, 1000);
const app = await openWorkApplication({
  dataDir,
  delayMs: 10,
  testSimulation: true,
  testHooks: mode === 'seed' ? {
  onToolStart: async taskId => {
    if (!pauseSecond) return;
    process.send?.({ event: 'boundary', taskId, reserved: app.budget.reserved('recovery-parent'), calls: app.base.metrics().modelRequests });
    await new Promise(() => {});
  },
} : {} });
try {
  if (mode === 'seed') {
    const main = app.base.bots.list().find(b => b.isMain)!;
    const a = app.base.bots.create({ name: '已完成的专业 Bot', purpose: '恢复验收' }, 'recovery-a').bot;
    const b = app.base.bots.create({ name: '执行中的专业 Bot', purpose: '恢复验收' }, 'recovery-b').bot;
    app.createRun({ runId: 'recovery-parent', originBotId: main.botId, projectId: 'inbox', objective: '验证部分完成时恢复' });
    const first = app.delegationRequest({ delegationId: 'recovery-first', parentRunId: 'recovery-parent', botId: a.botId, objective: '已完成子任务', maxRequests: 6 });
    await app.delegations.execute(first);
    pauseSecond = true;
    const second = app.delegationRequest({ delegationId: 'recovery-second', parentRunId: 'recovery-parent', botId: b.botId, objective: '未完成子任务', maxRequests: 6 });
    await app.delegations.executeMany([first, second]);
  } else {
    const recovery = await app.recover();
    const tasks = app.base.tasks.list();
    process.send?.({ event: 'recovered', recovery, reserved: app.budget.reserved('recovery-parent'), calls: app.base.metrics().modelRequests,
      taskCount: tasks.length, mappings: await app.base.runtime.mappingCount(),
      replies: tasks.map(t => app.base.tasks.chat(t.botId).filter(m => m.taskId === t.taskId && m.role === 'assistant').length) });
    await app.close(); process.disconnect?.();
  }
} catch (error) { await app.close(); throw error; }
