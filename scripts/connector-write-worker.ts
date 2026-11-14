/**
 * SIGKILL drill for connector writes. `send-landed` / `send-lost` confirm a write card and stop at the POST (after or
 * before the fake service stored it) until the parent kills the process; `recover` reopens the same data dir and
 * reports what startup reconciliation made of the interrupted send. The fake service keeps its comments in a file
 * so they survive the kill, like a real remote service would.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openApplication } from '../src/app/bootstrap.js';
import { EXTERNAL_ACTION, type ExternalAction } from '../src/connectors/framework/actions.js';
import type { ConnectorFetch } from '../src/connectors/framework/http.js';
import type { BotDefinition } from '../src/contracts/domain.js';
import { DEMO_TOKEN, demoPlugin, DemoService } from '../tests/fixtures/demo-connector.js';

const [mode, dir] = process.argv.slice(2);
const stateFile = join(dir, 'remote-comments.json');
const service = new DemoService();
let posts = 0;

const fetcher: ConnectorFetch = async (input, init) => {
  service.comments = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : [];
  const post = (init?.method ?? 'GET') === 'POST';
  if (post) posts++;
  if (post && mode === 'send-lost') {
    process.send?.({ event: 'boundary' });
    await new Promise(() => undefined);
  }
  const response = await service.fetch(input, init);
  writeFileSync(stateFile, JSON.stringify(service.comments));
  if (post && mode === 'send-landed') {
    process.send?.({ event: 'boundary' });
    await new Promise(() => undefined);
  }
  return response;
};

const app = await openApplication({
  dataDir: join(dir, 'app'),
  delayMs: 1,
  testSimulation: true,
  connectorPlugins: [demoPlugin],
  connectorFetch: fetcher,
});

if (mode === 'recover') {
  await app.externalActions.whenRecovered();
  const actions = app.store.list<ExternalAction>(EXTERNAL_ACTION);
  process.send?.({ event: 'recovered', actions, posts });
  await app.close();
  process.exit(0);
}

const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
await app.connectors.install('demo', { token: DEMO_TOKEN });
await app.connectors.setGrant(main.botId, 'demo', ['acme/widgets']);
const task = app.tasks.send(main.botId, '在 acme/widgets #1 下评论：已修复', 'drill-task');
const args = { repo: 'acme/widgets', number: 1, body: '已修复' };
const proposal = app.proposals.create({
  runId: task.runId,
  taskId: task.taskId,
  botId: main.botId,
  tool: 'connector_write',
  args: {
    connectorId: 'demo',
    tool: 'demo_comment',
    repo: 'acme/widgets',
    args,
    preview: { target: 'acme/widgets #1', title: '评论', body: '已修复' },
  },
  instruction: '在 acme/widgets #1 下评论：已修复',
  summary: 'Demo · acme/widgets #1：评论',
});
await app.externalActions.confirm(proposal.proposalId, 'drill-confirm');
