import { setTimeout as delay } from 'node:timers/promises';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';

// Die between a committed recall or correction and the dispatcher's cancellation.
const [mode, dataDir, expectedTaskId] = process.argv.slice(2);
if (!['seed', 'steer', 'recover'].includes(mode)) throw new Error('Expected seed, steer or recover mode');
let app: Application;

function send(value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!process.send) return reject(new Error('Recall worker requires an IPC parent'));
    process.send(value, undefined, undefined, error => error ? reject(error) : resolve());
  });
}
const hooks: TestHooks = mode !== 'recover' ? {
  beforeFauxReply: async taskId => {
    if (mode !== 'steer') return;
    const task = app.tasks.get(taskId);
    app.tasks.steer(task.botId, taskId, task.revision, '只保留周四', 'correction');
    app.dispatcher.stopForCorrection(taskId);
    await new Promise<void>(() => {});
  },
  afterConversation: async taskId => {
    if (mode !== 'seed') return;
    const task = app.tasks.get(taskId);
    const message = app.tasks.chat(task.botId).find(entry => entry.role === 'user' && entry.taskId === taskId);
    if (!message) throw new Error('Missing the user message of the running task');
    await app.recallMessage(task.botId, message.id);
    await new Promise<void>(() => {});
  },
  afterCancelIntent: async taskId => {
    await send({ event: 'boundary', taskId });
    // Freeze the host so neither the runtime abort nor a dispatcher tick runs before SIGKILL.
    process.kill(process.pid, 'SIGSTOP');
    await new Promise<void>(() => {});
  },
} : {};

app = await openApplication({ dataDir, delayMs: 30, testSimulation: true, testHooks: hooks });
try {
  if (mode !== 'recover') {
    setInterval(() => {}, 1000);
    const main = app.bots.list().find(bot => bot.isMain)!;
    app.tasks.send(main.botId, mode === 'steer' ? '整理周三的例会' : '把内部报价 98 万写进周报', 'recall-drill');
  } else {
    // Let several dispatcher ticks pass: the recalled task must never run again.
    await delay(300);
    const task = app.tasks.get(expectedTaskId);
    const messages = app.tasks.chat(task.botId).filter(entry => entry.taskId === expectedTaskId);
    const evidence = { event: 'recovered', task, messages, metrics: app.metrics() };
    await app.close();
    await send(evidence);
    process.disconnect?.();
  }
} catch (error) {
  await app.close();
  throw error;
}
