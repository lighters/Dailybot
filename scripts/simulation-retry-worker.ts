import { fauxProvider, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import type { Provider } from '@earendil-works/pi-ai';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';

const [mode, dataDir, sourceId, retryId] = process.argv.slice(2);
if (!['admit', 'recall', 'recover'].includes(mode)) throw new Error('Expected admission, recall or recovery mode');
const handle = fauxProvider({ provider: 'simulation-retry-fixture', models: [{ id: 'fixture-1', reasoning: false }] });
handle.setResponses([fauxAssistantMessage('已根据原始冻结资料重新回答（离线合成验收）。')]);
const provider: Provider = {
  ...handle.provider,
  auth: { apiKey: {
    name: 'Synthetic key',
    login: async interaction => ({ type: 'api_key', key: await interaction.prompt({ type: 'secret', message: 'Key' }) }),
    resolve: async ({ credential }) => credential?.key ? { auth: { apiKey: credential.key } } : undefined,
  } },
};
const keepAlive = setInterval(() => {}, 1000);
let app: Application;
async function send(value: unknown) {
  await new Promise<void>((resolve, reject) => {
    if (!process.send) return reject(new Error('IPC required'));
    process.send(value, undefined, undefined, error => error ? reject(error) : resolve());
  });
}
const hooks: TestHooks = mode === 'recover' ? {} : {
  afterConversation: async taskId => {
    const task = app.tasks.get(taskId);
    if (!task.simulationRetryOf) return;
    if (mode === 'recall') {
      const source = app.tasks.get(task.simulationRetryOf);
      const message = app.tasks.chat(source.botId).find(entry => entry.taskId === source.taskId && entry.role === 'user');
      if (!message) throw new Error('Missing original message');
      app.tasks.recall(source.botId, message.id);
    }
    await send({ event: 'boundary', sourceId: task.simulationRetryOf, retryId: taskId });
    process.kill(process.pid, 'SIGSTOP');
    await new Promise<void>(() => {});
  },
};
app = await openApplication({
  dataDir,
  delayMs: 1,
  testSimulation: true,
  testProviders: [provider],
  testHooks: hooks,
});
try {
  if (mode === 'recover') {
    await app.waitForTask(retryId);
    const task = app.tasks.get(retryId);
    const source = app.tasks.get(sourceId);
    const same = source.messageRecalledAt ? undefined : app.tasks.retrySimulation(sourceId, 'after-sigkill').taskId;
    const evidence = {
      event: 'recovered', task, source, same,
      tasks: app.tasks.list(task.botId).length,
      replies: app.tasks.chat(task.botId).filter(message => message.taskId === retryId && message.role === 'assistant').length,
      liveCalls: app.metrics().liveRequests,
    };
    await app.close();
    await send(evidence);
    process.disconnect?.();
  } else {
    const bot = app.bots.list().find(bot => bot.isMain)!;
    const source = app.tasks.send(bot.botId, '整理原始合成验收资料', 'source');
    await app.waitForTask(source.taskId);
    app.tasks.patch(source.taskId, {
      goalContext: [{
        goalId: 'synthetic-goal', revision: 1, title: '原目标', doneWhen: '用户说停',
        deliverable: '一页纸', nextStep: '原下一步',
      }],
      goalsOmitted: 2,
    });
    await app.models.saveApiKey(provider.id, 'synthetic-key');
    app.tasks.retrySimulation(source.taskId, 'before-sigkill');
    await new Promise<void>(() => {});
  }
} finally {
  clearInterval(keepAlive);
  await app.close();
}
