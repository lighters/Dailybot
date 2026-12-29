import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { getCurrentTools } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux';
import { createHttpServer } from '../../src/api/routes.js';
import { openApplication } from '../../src/app/bootstrap.js';
import { grantRepos, repositoryPair } from '../../tests/fixtures/repository-pair.js';

const dataDir = await realpath(process.argv[2]);
assert.equal(dirname(dataDir), await realpath(tmpdir()));
assert(basename(dataDir).startsWith('dailybot-e2e-'));
const handle = fauxProvider({
  provider: 'test-catalog',
  models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
});
const reads: string[] = [];
const seen: { discovery: boolean; gitee: boolean; github: boolean; count: number }[] = [];
const capture = (output: ReturnType<typeof fauxAssistantMessage>): FauxResponseFactory => ({ messages }) => {
  const names = getCurrentTools(messages).map(tool => tool.name);
  seen.push({
    discovery: names.includes('load_app_tools'), gitee: names.includes('gitee_list_issues'),
    github: names.includes('github_list_issues'), count: names.length,
  });
  return output;
};
const issues = (id: string) => capture(fauxAssistantMessage(
  fauxToolCall('gitee_list_issues', { repo: 'acme/widgets' }, { id }), { stopReason: 'toolUse' }));
const report: FauxResponseFactory = (...args) => {
  assert(JSON.stringify(args[0].messages.at(-1)).includes('修复日期'));
  return capture(fauxAssistantMessage('查到一条开放事项，修复日期。'))(...args);
};
handle.appendResponses([
  capture(fauxAssistantMessage(fauxToolCall('load_app_tools', { connector: 'gitee' }, { id: 'load' }), { stopReason: 'toolUse' })),
  issues('implicit'), report, issues('explicit'), report,
]);
const app = await openApplication({ dataDir, delayMs: 1, testProviders: [handle.provider], connectorFetch: repositoryPair(reads) });
await grantRepos(app, app.bots.list().find(bot => bot.isMain)!.botId);
const server = await createHttpServer(app);
server.get('/__e2e/tools', async () => ({
  seen, reads, calls: app.store.db.prepare('SELECT count(*) AS n FROM calls').get()?.n,
}));
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT) });
async function close() {
  await server.close();
  await app.close();
}
process.once('SIGTERM', () => void close());
process.once('SIGINT', () => void close());

