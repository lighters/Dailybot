import assert from 'node:assert/strict';
import { getCurrentTools } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { openApplication } from '../../src/app/bootstrap.js';
import { gitee, grantRepos, repositoryPair } from './repository-pair.js';

const [dataDir, mode] = process.argv.slice(2);
assert(dataDir && process.send && ['keep', 'revoke'].includes(mode));
const model = fauxProvider({
  provider: 'reload-reads',
  models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
});
const reads: string[] = [];
const app = await openApplication({ dataDir, delayMs: 1, testProviders: [model.provider], connectorFetch: repositoryPair(reads) });
const botId = app.bots.create({ name: '项目助手' }, 'project').bot.botId;
await grantRepos(app, botId);
model.appendResponses([
  () => fauxAssistantMessage(fauxToolCall('load_app_tools', { connector: 'gitee' }, { id: 'load' }), { stopReason: 'toolUse' }),
  async ({ messages }) => {
    assert(getCurrentTools(messages).some(tool => tool.name === 'gitee_list_issues'));
    assert.equal(reads.length, 0);
    if (mode === 'revoke') await app.connectors.setGrant(botId, gitee.connectorId, []);
    process.send!({ taskId: task.taskId });
    return new Promise<never>(() => {});
  },
]);
const task = app.tasks.send(botId, '请整理项目进展', 'progress');
await app.waitForTask(task.taskId);
throw new Error('Expected termination after loading app tools');
