import { openApplication } from '../src/app/bootstrap.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';
const [mode, dataDir, stage] = process.argv.slice(2);
if (mode === 'seed') setInterval(() => {}, 1000); // Keep a deliberately paused worker alive until SIGKILL.
const barrier = async (runId: string) => {
  process.send?.({ event: 'boundary', stage, taskId: runId });
  await new Promise(() => {});
};
const hooks: TestHooks = mode === 'seed' ? { [stage]: barrier } : {};
const app = await openApplication({ dataDir, delayMs: 30, testSimulation: true, testHooks: hooks });
try {
  if (mode === 'seed') {
    const bot = stage === 'afterBotCreated' || stage === 'afterHandoffAdmitted' ? app.bots.list().find(b => b.isMain)!
      : app.bots.create({ name: '恢复演练 Bot', purpose: '验证模拟任务重启恢复' }, 'drill-bot').bot;
    if(stage==='afterHandoffAdmitted')app.bots.create({name:'恢复会议助手',purpose:'整理会议资料'},'handoff-bot');
    app.tasks.send(bot.botId, stage === 'afterHandoffAdmitted' ? '让「恢复会议助手」负责：整理会议待办' : stage === 'afterBotCreated' ? '创建一个会议助手，负责准备会议和整理纪要' : stage === 'afterRoutineChanged' ? '每个工作日10:26和16:26帮我准备会议' : '强杀后继续原任务', 'drill-input');
  } else {
    const task = app.tasks.list()[0];
    await app.waitForTask(task.taskId);
    process.send?.({ event: 'recovered', task: app.tasks.get(task.taskId), metrics: app.metrics(), mappings: await app.runtime.mappingCount(),
      replies: app.tasks.chat(task.botId).filter(m => m.taskId && m.role === 'assistant').length,
      createdBots: app.bots.list().filter(b => b.name === '会议助手').length,
      routines: app.workspace.details(task.botId).routines, children: app.handoffs.children(task.taskId),
      childReplies: app.handoffs.children(task.taskId).map(child=>app.tasks.chat(child.botId).filter(m=>m.taskId===child.taskId&&m.role==='assistant').length) });
    await app.close(); process.disconnect?.();
  }
} catch (error) { await app.close(); throw error; }
