import { isAbsolute } from 'node:path';
import { openApplication } from '../src/app/bootstrap.js';
import type { Deliverable } from '../src/contracts/deliverable.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from './worker-deadline.js';

// Only the provider/content are synthetic: Pi, product persistence and the parent's SIGKILL are real.
const [mode, dataDir, scenario, originalTaskId] = process.argv.slice(2);
if (mode !== 'seed' && mode !== 'recover') throw new Error('Expected seed or recover mode');
if (!dataDir || !isAbsolute(dataDir)) throw new Error('An explicit isolated absolute data directory is required');
if (!['success', 'failure', 'cancel', 'recall'].includes(scenario)) throw new Error('Unknown Page recovery scenario');
// The deliberately unresolved hook must keep the seed process alive until the parent kills it.
if (mode === 'seed') setInterval(() => {}, WORKER_MESSAGE_TIMEOUT_MS);
const barrier = () => new Promise<void>(() => {});
const hooks: TestHooks = mode === 'seed' && scenario !== 'recall' ? {
  afterPagePublished: async taskId => {
    process.send?.({ event: 'boundary', ...await snapshot(taskId) });
    await barrier();
  },
  afterCancelIntent: async taskId => {
    process.send?.({ event: 'cancelled', ...await snapshot(taskId) });
    await barrier();
  },
} : {};
const app = await openApplication({
  dataDir,
  delayMs: scenario === 'recall' ? WORKER_MESSAGE_TIMEOUT_MS : 1,
  testSimulation: true,
  ...(scenario === 'failure' ? { maxRequests: 1 } : {}),
  testHooks: hooks,
});

async function snapshot(taskId: string) {
  const task = app.tasks.get(taskId);
  const page = app.pages.read(`dlv:${taskId}`);
  return {
    task,
    page,
    pages: app.store.listWhere<Deliverable>('deliverable', { botId: task.botId }),
    calls: app.store.calls(task.runId),
    liveCalls: app.store.liveCalls(),
    mappings: await app.runtime.mappingCount(),
    tasks: app.tasks.list(task.botId).map(item => item.taskId),
    replies: app.tasks.chat(task.botId).filter(message => message.taskId === taskId && message.role === 'assistant').length,
  };
}

if (scenario === 'recall') {
  if (mode === 'seed') {
    const bot = app.bots.create({ name: '撤回作者', purpose: '合成恢复' }, 'recall-author').bot;
    const source = app.tasks.send(bot.botId, '请写一份报告', 'source');
    const page = app.pages.publish(source.taskId, {
      instruction: source.prompt, title: '合成报告', content: 'RECALL_RECOVERY_BODY',
    });
    app.tasks.finish(source.taskId, 'succeeded', '文档已保存');
    const reader = app.tasks.send(bot.botId, '总结报告', 'reader', { pageReference: { id: page.id, version: 1 } });
    app.tasks.recall(bot.botId, app.store.taskMessageIds(source.taskId, 'user')[0]);
    process.send?.({ event: 'boundary', task: app.tasks.get(reader.taskId), calls: app.store.calls(reader.runId) });
    await barrier();
  } else {
    const task = app.tasks.get(originalTaskId);
    const calls = app.store.calls(task.runId);
    const liveCalls = app.store.liveCalls();
    await app.close();
    process.send?.({ event: 'recovered', task, calls, liveCalls });
    process.disconnect?.();
  }
} else if (mode === 'seed') {
  const bot = app.bots.create({ name: '合成恢复作者', purpose: '仅用 Faux 验证 Page 恢复' }, 'page-author').bot;
  const task = app.tasks.send(bot.botId, '请生成一份项目报告文档', 'page-recovery-input');
  process.once('message', async command => {
    if (command === 'cancel') await app.cancelTask(task.taskId);
  });
} else {
  try {
    await app.waitForTask(originalTaskId, WORKER_MESSAGE_TIMEOUT_MS);
    const evidence = await snapshot(originalTaskId);
    await app.close();
    process.send?.({ event: 'recovered', ...evidence });
    process.disconnect?.();
  } catch (error) {
    await app.close();
    throw error;
  }
}
