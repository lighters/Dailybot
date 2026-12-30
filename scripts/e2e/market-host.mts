// Only the remote services and model are synthetic. Browser → HTTP → grant → runtime → plugin calls use production code.
import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createHttpServer } from '../../src/api/routes.js';
import { openApplication } from '../../src/app/bootstrap.js';
import type { ConnectorFetch } from '../../src/connectors/framework/http.js';
import { DOC_ID, FakeFeishu, WIKI_DOC_ID, WIKI_NODE_ID, WIKI_ALIAS_NODE_ID } from '../../tests/fixtures/fake-feishu.js';
import { managedWecomFixture } from '../../tests/fixtures/wecom/managed-cli.js';

const dir = await realpath(process.argv[2]);
assert.equal(dirname(dir), await realpath(tmpdir()));
assert(basename(dir).startsWith('dailybot-e2e-'));
const fixture = await managedWecomFixture(dir);
const feishu = new FakeFeishu();
const gitee: string[] = [];
let issueState = 'open';
let nextGiteeError: number | undefined;
const unexpected: string[] = [];
const models: { name: string; tools: string[]; evidence: boolean }[] = [];
const repository = (name: string) => ({ full_name: `acme/${name}`, private: true });
const connectorFetch: ConnectorFetch = async (input, init) => {
  if (input === fixture.release.url) return fixture.fetcher(input, init);
  const url = new URL(input);
  if (url.origin === 'https://open.larksuite.com' || url.origin === 'https://open.feishu.cn') return feishu.fetch(input, init);
  if (url.origin === 'https://gitee.com' && url.pathname.startsWith('/api/v5/') && (init?.method ?? 'GET') === 'GET') {
    const path = url.pathname.slice('/api/v5'.length);
    gitee.push(path);
    if (nextGiteeError) {
      const status = nextGiteeError;
      nextGiteeError = undefined;
      return Response.json({ message: 'synthetic-only' }, { status });
    }
    if (path === '/repos/acme/public' && !url.search && init?.credentials === 'omit') {
      return Response.json({ full_name: 'acme/public', private: false });
    }
    if (/^\/repos\/acme\/public\/contents\/(then|now)\.md$/u.test(path) && url.search === '?ref=main' && init?.credentials === 'omit') {
      const name = path.split('/').at(-1)!;
      const action = name === 'then.md' ? '由小禾在周三前提交清单。' : '清单由小乔负责，截止改为周四。';
      const body = '# 研发周会\n## 参会人\n测试名单勿附带\n## 会议结论\n' + action + '\n## 其他\n不应携带的草稿';
      return Response.json({
        name, type: 'file', path: name, size: Buffer.byteLength(body), html_url: 'https://gitee.com/acme/public/blob/main/' + name,
        encoding: 'base64', content: Buffer.from(body).toString('base64'),
      });
    }
    if (path === '/repos/acme/public/issues/I987' && !url.search && init?.credentials === 'omit') {
      return Response.json({
        number: 'I987', title: '校对公开教程', state: issueState, body: '小林周五前补充示例。',
        repository: { full_name: 'acme/public', private: false }, html_url: 'https://gitee.com/acme/public/issues/I987',
      });
    }
    if (url.searchParams.get('access_token') !== 'test-market-access') return Response.json({}, { status: 401 });
    if (path === '/user') return Response.json({ login: 'demo', name: '阿青' });
    if (path === '/user/repos') {
      if (url.searchParams.get('page') === '1') return Response.json(Array.from({ length: 50 }, (_, i) => repository(`repo-${i}`)));
      return Response.json([repository('docs'), repository('archive')]);
    }
    if (path === '/repos/acme/widgets' || path === '/repos/acme/docs') return Response.json(repository(path.split('/')[3]));
    if (path === '/repos/acme/widgets/issues/I987') return Response.json({
      id: 578, number: 'I987', title: '批量导出进度', state: issueState, body: '核对原文件和预览。',
      html_url: 'https://gitee.com/acme/widgets/issues/I987',
    });
    if (path === '/repos/acme/widgets/issues/I987/comments') return Response.json([{ body: '已交给小林跟进。' }]);
    if (path === '/repos/acme/docs/issues') return Response.json([]);
    if (path === '/repos/acme/widgets/issues') return Response.json([{
      number: 'I987', title: '批量导出进度', state: 'open', html_url: 'https://gitee.com/acme/widgets/issues/I987',
    }]);
  }
  unexpected.push(url.host + url.pathname);
  throw new Error('Unexpected provider request');
};

const provider = fauxProvider({
  provider: 'fake-market',
  models: [{ id: 'market', reasoning: false, contextWindow: 128000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
});
function query(name: string, args: Record<string, string>, evidence: string, answer: string) {
  provider.appendResponses([
    context => {
      const tools = context.messages.filter(m => m.role === 'system').flatMap(m => m.toolsAdded ?? []).map(tool => tool.name);
      models.push({ name, tools, evidence: false });
      return fauxAssistantMessage(fauxToolCall(name, args, { id: `market-${models.length}` }), { stopReason: 'toolUse' });
    },
    context => {
      const last = context.messages.at(-1);
      const matches = last?.role === 'toolResult' && last.toolName === name && JSON.stringify(last.content).includes(evidence);
      models[models.length - 1].evidence = matches;
      return fauxAssistantMessage(fauxText(matches ? answer : '合成验收没有读到所选资料。'));
    },
  ]);
}

const guestReads: string[] = [];
const app = await openApplication({ dataDir: dir, delayMs: 1, connectorFetch, testWecomCliRelease: fixture.release,
  guestReader: async url => {
    guestReads.push(url);
    if (!url.endsWith('D'.repeat(27))) throw new Error('No guest access');
    return { url, title: '访客指南', body: '更新范围见第二节。' };
  },
  testProviders: [provider.provider] });
const other = app.bots.create({ name: '核验助手', purpose: '测试切换对话与回执' }, 'market-other').bot;
const server = await createHttpServer(app);
server.get('/__e2e/state', () => ({
  otherId: other.botId, downloads: fixture.requests.length, gitee, guestReads, unexpected, models, docId: DOC_ID,
  domains: [...feishu.hosts], requests: feishu.requests, sent: feishu.sent.length,
  wikiNode: WIKI_NODE_ID, wikiDoc: WIKI_DOC_ID, wikiAlias: WIKI_ALIAS_NODE_ID,
}));
server.post('/__e2e/wiki/move', () => {
  feishu.wikiDocument = DOC_ID;
  return { moved: true };
});
server.post<{ Params: { status: string } }>('/__e2e/gitee-next/:status', request => {
  const status = Number(request.params.status);
  assert([401, 403, 503].includes(status));
  nextGiteeError = status;
  return { status };
});
server.post<{ Params: { id: string } }>('/__e2e/next/:id', request => {
  switch (request.params.id) {
    case 'then':
    case 'now': {
      const day = request.params.id === 'then' ? '周三' : '周四';
      const person = request.params.id === 'then' ? '小禾' : '小乔';
      provider.appendResponses([context => {
        const input = JSON.stringify(context.messages);
        const valid = input.includes(day) && !/测试名单勿附带|不应携带的草稿/u.test(input);
        return fauxAssistantMessage(fauxText(valid ? '行动项：清单｜负责人：' + person + '｜期限：' + day : '合成资料范围有误'));
      }]);
      break;
    }
    case 'gitee':
      query('gitee_list_issues', { repo: 'acme/widgets' }, '批量导出进度', '尚未关闭 #I987 · 批量导出进度。');
      break;
    case 'issue':
      query('gitee_get_issue', { repo: 'acme/widgets', number: 'I987' }, '小林跟进', '小林在跟进批量导出进度。');
      break;
    case 'feishu':
      query('feishu_read_doc', { page: `page:${DOC_ID}` }, '本周计划', '资料中列出了本周计划。');
      break;
    case 'wiki':
      query('feishu_read_doc', { page: `page:${WIKI_DOC_ID}` }, '本周已完成验收', '知识库周报已完成验收。');
      break;
    case 'wecom':
      query('wecom_read_doc', { page: 'page:doc_1' }, '接入企业微信', '本周已经接入企业微信。');
      break;
    default: throw new Error('Unsupported fixture');
  }
  return { queued: true };
});
server.post<{ Params: { state: string } }>('/__e2e/issue/:state', request => {
  assert(['open', 'progressing', 'closed', 'rejected'].includes(request.params.state));
  issueState = request.params.state;
  return { issueState };
});
// Advance only the temporary fixture's one watch. Exercise the real scheduler without changing the machine clock.
server.post<{ Params: { bot: string } }>('/__e2e/tick/:bot', async request => {
  const current = () => app.workspace.details(request.params.bot).routines;
  const [plan] = current();
  assert.equal(current().length, 1);
  assert(plan.issueWatch && !plan.paused && plan.nextRunAt);
  await app.workspace.tick(Date.parse(plan.nextRunAt));
  const [next] = current();
  if (next.lastTaskId && next.lastTaskId !== plan.lastTaskId) await app.waitForTask(next.lastTaskId, 8000);
  return current()[0];
});
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT) });
async function close() {
  await server.close();
  await app.close();
  process.exit(0);
}
process.once('SIGTERM', () => void close());
process.once('SIGINT', () => void close());
