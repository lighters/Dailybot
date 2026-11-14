import { join } from 'node:path';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { openApplication } from '../src/app/bootstrap.js';
import { updateComputerSettings, type ExecutionMode } from '../src/computer/settings.js';
import { pendingItems } from '../src/tasks/pending.js';

const WORKER_DELAY_MS = 30;
const POLL_MS = 20;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const [mode, home, execution] = process.argv.slice(2) as ['seed' | 'recover', string, ExecutionMode];
const dataDir = join(home, 'app');
// Long enough to outlast the recovery worker's start even under a loaded full test run; the test asserts the orphan
// is gone, so the command never gets to write.
const COMMAND = `sleep 30; echo done >> ${join(home, 'ran')}`;

const fake = fauxProvider({
  provider: 'fake-r',
  models: [{ id: 'r1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
});
if (mode === 'seed') {
  fake.appendResponses([
    fauxAssistantMessage(fauxToolCall('run_command', { command: COMMAND, reason: '恢复演练' }, { id: 'drill' }), {
      stopReason: 'toolUse',
    }),
  ]);
  setInterval(() => {}, 1000); // Keep the worker alive until SIGKILL.
} else {
  fake.appendResponses([fauxAssistantMessage(fauxText('宿主中断后已恢复'))]);
}

const app = await openApplication({
  dataDir,
  delayMs: WORKER_DELAY_MS,
  testSimulation: true,
  testProviders: [fake.provider],
  computerShell: '/bin/sh',
  computerHome: home,
});
const pending = () => pendingItems(app.store, app.questions, app.computer.commands);
try {
  if (mode === 'seed') {
    updateComputerSettings(app.store, { execution });
    const main = app.bots.list().find(bot => bot.isMain);
    if (!main) throw new Error('main bot missing');
    const task = app.tasks.send(main.botId, '强杀命令演练', 'computer-drill');
    const boundary = execution === 'always' ? 'running' : 'pending_approval';
    for (;;) {
      const row = app.computer.commands.listForTask(task.taskId)[0];
      if (row?.status === boundary && (boundary !== 'running' || row.pid)) {
        process.send?.({ event: 'boundary', row, pending: pending() });
        break;
      }
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
  } else {
    const task = app.tasks.list()[0];
    await app.waitForTask(task.taskId);
    process.send?.({
      event: 'recovered', task: app.tasks.get(task.taskId), rows: app.computer.commands.listForTask(task.taskId), pending: pending(),
    });
    await app.close();
    process.disconnect?.();
  }
} catch (error) {
  await app.close();
  throw error;
}
