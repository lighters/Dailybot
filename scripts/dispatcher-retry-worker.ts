import { openApplication } from '../src/app/bootstrap.js';

const [dataDir] = process.argv.slice(2);
if (!dataDir) throw new Error('Retry drill requires an isolated data directory');

// Dispatcher timers are unref'ed; the deliberately interrupted host must stay alive until its parent sends SIGKILL.
const keepalive = setInterval(() => {}, 1000);
const clock = new Date('2026-11-02T12:00:00.000Z');
let projectionCalls = 0;
const app = await openApplication({
  dataDir,
  delayMs: 0,
  testSimulation: true,
  dispatcherNow: () => clock,
  testHooks: {
    beforeProjection: () => {
      projectionCalls += 1;
      throw new Error('Synthetic projection storage unavailable');
    },
  },
});

try {
  const bot = app.bots.create({ name: '退避恢复助手', purpose: '仅验证合成任务恢复' }, 'retry-drill-bot').bot;
  const prompt = '整理以下合成结果：\n# 合成验收成果\n仅验证持久退避，不访问外部资料。';
  const task = app.tasks.send(bot.botId, prompt, 'retry-drill-input', { origin: 'routine' });
  const observe = () => {
    const saved = app.tasks.get(task.taskId);
    if (!saved.recoveryRetry) return;
    unsubscribe();
    process.send?.({ event: 'boundary', task: saved, calls: app.store.calls(), projectionCalls });
  };
  const unsubscribe = app.store.onEvent(observe);
  observe();
  app.dispatcher.tick();
} catch (error) {
  clearInterval(keepalive);
  await app.close();
  throw error;
}
