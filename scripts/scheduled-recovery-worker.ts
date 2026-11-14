import { join } from 'node:path';
import { openApplication } from '../src/app/bootstrap.js';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';

const [mode, dataDir, stage, expectedTaskId] = process.argv.slice(2);
const routineId = 'scheduled-recovery-routine', routineName = '离线会议准备';
let scheduledAt: string;
if (mode === 'seed') {
  const fixture = new ProductStore(join(dataDir, 'product.sqlite'));
  const bots = new BotService(fixture), bot = bots.create({ name: '计划恢复助手' }, 'scheduled-recovery-bot').bot;
  scheduledAt = new Date(Date.now() - 3 * 86400_000).toISOString();
  fixture.put('bot-routine', routineId, { id: routineId, botId: bot.botId, name: routineName,
    // Intentionally contains scheduling language: automatic execution must not manage plans.
    prompt: '准备会议议程，说明每天上午9点安排的讨论重点', revision: 4, paused: false,
    schedule: { kind: 'interval', intervalMinutes: 5 }, nextRunAt: scheduledAt });
  fixture.close();
}
function barrier(taskId: string) {
  process.send?.({ event: 'boundary', taskId, stage, routineId, routineName, scheduledAt });
  // Stop the entire process at the real durable boundary; the parent performs SIGKILL.
  process.kill(process.pid, 'SIGSTOP');
}
const hooks: TestHooks & { afterRoutineAdmission?: (taskId: string) => void } = mode === 'seed'
  ? stage === 'afterRoutineAdmission' ? { afterRoutineAdmission: barrier } : { beforeProjection: barrier }
  : {};
const app = await openApplication({ dataDir, delayMs: 10, testSimulation: true, testHooks: hooks });
try {
  if (mode === 'seed') {
    setInterval(() => {}, 1000);
    app.workspace.tick();
  } else {
    const task = app.tasks.get(expectedTaskId);
    await app.waitForTask(task.taskId);
    // Repeated catch-up ticks must not backfill missed days or re-admit this occurrence.
    app.workspace.tick(); app.workspace.tick();
    process.send?.({ event: 'recovered', task: app.tasks.get(task.taskId), tasks: app.tasks.list(task.botId), metrics: app.metrics(),
      mappings: await app.runtime.mappingCount(), routines: app.workspace.details(task.botId).routines,
      userMessages: app.tasks.chat(task.botId).filter(m => m.taskId === task.taskId && m.role === 'user').length,
      replies: app.tasks.chat(task.botId).filter(m => m.taskId === task.taskId && m.role === 'assistant').length });
    await app.close(); process.disconnect?.();
  }
} catch (error) { await app.close(); throw error; }
