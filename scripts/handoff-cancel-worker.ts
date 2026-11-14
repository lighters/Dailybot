import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';
import { taskDelegations } from '../src/contracts/domain.js';

const [mode, dataDir, expectedParentTaskId] = process.argv.slice(2);
if (mode !== 'seed' && mode !== 'recover') throw new Error('Expected seed or recover mode');
let app: Application;

function send(value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send) return reject(new Error('Cancellation worker requires an IPC parent'));
    process.send(value, undefined, undefined, error => error ? reject(error) : resolve());
  });
}
const hooks: TestHooks = mode === 'seed' ? {
  afterHandoffAdmitted: async parentTaskId => {
    await app.cancelTask(parentTaskId);
    // This tool stays pending until the test kills the host; completing it would move the durable boundary.
    await new Promise<void>(() => {});
  },
  afterCancelIntent: async parentTaskId => {
    const parent = app.tasks.get(parentTaskId);
    const [receipt] = taskDelegations(parent);
    if (!receipt || parent.origin === 'delegation') throw new Error('Expected cancellation of the admitted parent');
    await send({ event: 'boundary', stage: 'afterCancelIntent', parentTaskId, childTaskId: receipt.childTaskId });
    // Freeze the whole host before asynchronous conversation cancellation or dispatcher ticks can continue.
    process.kill(process.pid, 'SIGSTOP');
    await new Promise<void>(() => {});
  },
} : {};

app = await openApplication({ dataDir, delayMs: 30, testSimulation: true, testHooks: hooks });
try {
  if (mode === 'seed') {
    setInterval(() => {}, 1000);
    const main = app.bots.list().find(bot => bot.isMain)!;
    app.bots.create({ name: '恢复验证助手', purpose: '验证本地交接取消后的恢复' }, 'cancel-recovery-bot');
    app.tasks.send(main.botId, '让「恢复验证助手」负责：整理会议待办', 'cancel-recovery-parent');
  } else {
    const parent = app.tasks.get(expectedParentTaskId);
    const [receipt] = taskDelegations(parent);
    if (!receipt) throw new Error('Missing saved handoff identity');
    // Let multiple normal dispatcher ticks pass: cancelled children must never be scheduled again.
    await delay(300);
    const tasks = app.tasks.list(), taskIds = new Set(tasks.map(task => task.taskId));
    const product = new DatabaseSync(join(dataDir, 'product.sqlite'), { readOnly: true });
    const calls = product.prepare('SELECT id,run_id,status,provider FROM calls ORDER BY rowid').all();
    const outbox = product.prepare('SELECT run_id,task_id,state FROM outbox ORDER BY rowid').all();
    product.close();
    const evidence = { event: 'recovered', parentTaskId: parent.taskId, childTaskId: receipt.childTaskId, tasks, calls, outbox,
      messages: tasks.flatMap(task => app.tasks.chat(task.botId).filter(entry => entry.taskId === task.taskId && taskIds.has(entry.taskId))
        .map(({ taskId, role, content }) => ({ taskId, role, content }))),
      metrics: app.metrics(), mappings: await app.runtime.mappingCount() };
    await app.close(); await send(evidence); process.disconnect?.();
  }
} catch (error) { await app.close(); throw error; }
