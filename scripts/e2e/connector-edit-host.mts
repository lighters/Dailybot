import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';
import type { ConnectorFetch } from '../../src/connectors/framework/http.js';
import type { BotDefinition } from '../../src/contracts/domain.js';
import { DEMO_BODY_CHARACTERS, DEMO_TOKEN, demoPlugin, DemoService } from '../../tests/fixtures/demo-connector.js';

// R4-09 evidence host: the demo connector with a fake service, and one pending write card per screenshot width.
// What the fake service received is kept in <dir>/remote-comments.json. Synthetic data only; never the user's.
// Usage: node --import tsx scripts/e2e/connector-edit-host.mts <temp dir>   (port: DAILYBOT_PORT, default 4409)
const dir = realpathSync(resolve(process.argv[2] ?? '.'));
const inside = relative(realpathSync(tmpdir()), dir);
if (!process.argv[2] || !inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
  console.error('connector-edit-host.mts 只能使用临时目录');
  process.exit(2);
}
const CARDS = ['desktop', 'wide', 'phone', 'dark'];
const DRAFT = '已在 1.4.2 修复登录页白屏。\n请在测试环境验证后关闭这个 issue。\n\n—— 周报助手';
const remote = join(dir, 'remote-comments.json');
const service = new DemoService();
const fetcher: ConnectorFetch = async (input, init) => {
  service.comments = existsSync(remote) ? JSON.parse(readFileSync(remote, 'utf8')) : [];
  const response = await service.fetch(input, init);
  writeFileSync(remote, JSON.stringify(service.comments, null, 2));
  return response;
};
const app = await openApplication({
  dataDir: dir,
  delayMs: 1,
  testSimulation: true,
  connectorPlugins: [demoPlugin],
  connectorFetch: fetcher,
});
const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
await app.connectors.install('demo', { token: DEMO_TOKEN });
await app.connectors.setGrant(main.botId, 'demo', ['acme/widgets']);
const cards: Record<string, string> = {};
for (const name of CARDS) {
  const prompt = `在 acme/widgets #1 下评论修复情况（合成验收 · ${name}）`;
  const task = app.tasks.send(main.botId, prompt, `edit-host-${name}`);
  await app.waitForTask(task.taskId, 10_000);
  // The card the demo write tool makes; Faux never calls tools, so it is seeded with the same shape.
  const args = { repo: 'acme/widgets', number: 1, body: DRAFT };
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
      preview: { target: 'acme/widgets #1', title: '评论', body: DRAFT },
      edit: { minLength: 1, maxLength: DEMO_BODY_CHARACTERS },
    },
    instruction: prompt,
    summary: `Demo · acme/widgets #1：评论（${name}）`,
  });
  cards[name] = proposal.proposalId;
}
// A card of another kind, for the refusal check: the script dismisses it behind the page's back, then confirms.
const draftPrompt = '把修复说明整理好存到资料里（合成验收 · 拒绝）';
const draftTask = app.tasks.send(main.botId, draftPrompt, 'edit-host-refused');
await app.waitForTask(draftTask.taskId, 10_000);
const draft = app.proposals.proposeLibraryWrite(draftTask.taskId, {
  instruction: '把修复说明整理好存到资料里',
  title: '修复说明（合成）',
  content: '登录页白屏已在 1.4.3 修复。',
});
const libraryCard = 'proposalId' in draft ? draft.proposalId : '';
if (!libraryCard) {
  await app.close();
  throw new Error('connector-edit-host.mts 未能生成资料草稿卡');
}
writeFileSync(join(dir, 'seed.json'), JSON.stringify({ main: main.botId, cards, draft: DRAFT, remote, libraryCard }));
const server = await createHttpServer(app, { dataDir: dir });
const shutdown = () => void server.close().then(() => app.close()).then(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT ?? 4409) });
