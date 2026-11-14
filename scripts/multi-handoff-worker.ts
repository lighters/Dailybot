import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';
import { taskDelegations } from '../src/contracts/domain.js';

// G10 B1 drill: the host dies after the second of two handoffs is admitted; recovery must not repeat the first.
const [mode, dataDir, expectedParentTaskId] = process.argv.slice(2);
if (mode !== 'seed' && mode !== 'recover') throw new Error('Expected seed or recover mode');
let app: Application;

function send(value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send) return reject(new Error('Multi handoff worker requires an IPC parent'));
    process.send(value, undefined, undefined, error => error ? reject(error) : resolve());
  });
}
const hooks: TestHooks = mode === 'seed' ? {
  afterHandoffAdmitted: async parentTaskId => {
    const receipts = taskDelegations(app.tasks.get(parentTaskId));
    if (receipts.length < 2) return;
    await send({ event: 'boundary', parentTaskId, childTaskIds: receipts.map(receipt => receipt.childTaskId) });
    // Freeze before the second child can run; the test kills the host here.
    process.kill(process.pid, 'SIGSTOP');
    await new Promise<void>(() => {});
  },
} : {};

app = await openApplication({ dataDir, delayMs: 30, testSimulation: true, testHooks: hooks });
if (mode === 'seed') {
  setInterval(() => {}, 1000);
  const main = app.bots.list().find(bot => bot.isMain)!;
  app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'drill-meeting');
  app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'drill-research');
  app.tasks.send(main.botId, '让会议助手整理会议纪要，再让研究助手核对其中的风险', 'drill-parent');
} else {
  const parent = await app.waitForTask(expectedParentTaskId, 10_000);
  const children = app.tasks.children(parent.taskId);
  const product = new DatabaseSync(join(dataDir, 'product.sqlite'), { readOnly: true });
  const outbox = product.prepare('SELECT run_id,task_id,state FROM outbox ORDER BY rowid').all();
  product.close();
  const evidence = {
    event: 'recovered', parent, children, outbox,
    userMessages: children.map(child => app.tasks.chat(child.botId)
      .filter(entry => entry.taskId === child.taskId && entry.role === 'user').length),
  };
  await app.close();
  await send(evidence);
  process.disconnect?.();
}
