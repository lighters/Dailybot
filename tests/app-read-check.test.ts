import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHttpServer } from '../src/api/routes.js';
import { type Application, openApplication } from '../src/app/bootstrap.js';
import { feishuPlugin } from '../src/connectors/plugins/feishu/index.js';
import { giteePlugin } from '../src/connectors/plugins/gitee/index.js';
import { DISCONNECT_PENDING } from '../src/contracts/domain.js';
import { APP_ID, APP_SECRET, DOC_ID, FakeFeishu } from './fixtures/fake-feishu.js';

const repo = 'team/widgets';
let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;
let botId: string;
let feishu: FakeFeishu;
let lookups: URL[];
let result: () => Promise<Response>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-check-read-'));
  feishu = new FakeFeishu();
  lookups = [];
  result = async () => Response.json([{ title: '不能传到浏览器', number: 'I123', body: '不进聊天' }]);
  app = await openApplication({
    dataDir: dir, connectorPlugins: [giteePlugin, feishuPlugin],
    connectorFetch: async (input, init) => {
      const url = new URL(input);
      if (url.hostname !== 'gitee.com') return feishu.fetch(input, init);
      const path = url.pathname.replace('/api/v5', '');
      if (path === '/user') return Response.json({ login: 'synthetic' });
      if (path === '/repos/' + repo) return Response.json({ full_name: repo });
      lookups.push(url);
      if (path === '/repos/' + repo + '/issues' && init?.method === 'GET') return result();
      return Response.json({}, { status: 403 });
    },
  });
  server = await createHttpServer(app);
  botId = app.bots.list().find(bot => bot.isMain)!.botId;
});

afterEach(async () => {
  await server?.close();
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

const read = (connectorId: string, resource: string, revision = 1) => server.inject({
  method: 'POST', url: `/api/bots/${botId}/connectors/read-check`, payload: { connectorId, resource, revision },
});

async function grant() {
  await app.connectors.install('gitee', { token: 'synthetic-test-1' });
  await app.connectors.setGrant(botId, 'gitee', [repo]);
  lookups = [];
}

it('checks only an active assistant’s grant and connection, with no model or chat side effects', async () => {
  await grant();
  expect((await read('gitee', 'team/other')).statusCode).toBe(409);
  expect((await read('gitee', repo, 2)).statusCode).toBe(409);
  expect(lookups).toHaveLength(0);
  const check = await read('gitee', repo);
  expect(check.statusCode, check.body).toBe(200);
  expect(check.headers['cache-control']).toBe('no-store');
  expect(check.json()).toEqual({
    proof: { status: 'read', target: 'Issue 列表', count: 1, url: 'https://gitee.com/' + repo },
    checkedAt: expect.any(String),
  });
  expect(Number.isFinite(Date.parse(check.json().checkedAt))).toBe(true);
  expect(lookups).toHaveLength(1);
  expect(lookups[0].searchParams.get('per_page')).toBe('2');
  expect(lookups[0].searchParams.get('state')).toBe('all');
  expect(app.tasks.chat(botId)).toEqual([]);
  expect((await server.inject(`/api/bots/${botId}/chat`)).json().tasks).toEqual([]);
  result = async () => Response.json([]);
  const empty = await read('gitee', repo);
  expect(empty.json().proof).toEqual({ status: 'empty', target: 'Issue 列表', count: 0 });
  await app.connectors.setGrant(botId, 'gitee', []);
  expect((await read('gitee', repo)).statusCode).toBe(409);
  expect(lookups).toHaveLength(2);
});

it.each(['feishu.cn', 'larksuite.com'])('checks only document content or the newest group message on %s', async domain => {
  const page = 'page:' + DOC_ID;
  const chat = 'chat:oc_1';
  await app.connectors.install('feishu', { app_id: APP_ID, app_secret: APP_SECRET, domain });
  await app.connectors.setGrant(botId, 'feishu', [chat, page]);
  feishu.requests = [];
  const doc = await read('feishu', page);
  expect(doc.json().proof).toEqual({ status: 'read', target: '文档正文' });
  expect(doc.body).not.toMatch(/本周计划|周报/u);
  expect(doc.body).not.toContain(APP_SECRET);
  const group = await read('feishu', chat);
  expect(group.json().proof).toEqual({
    status: 'read', target: '群消息', count: 1, url: `https://applink.${domain}/client/chat/open?openChatId=oc_1`,
  });
  expect(feishu.requests).toEqual([
    `/docx/v1/documents/${DOC_ID}`, `/docx/v1/documents/${DOC_ID}/raw_content`, '/im/v1/messages',
  ]);
  expect([...feishu.hosts]).toEqual(['open.' + domain]);
  expect(feishu.sent).toEqual([]);
  expect(app.tasks.chat(botId)).toEqual([]);
});

it.each([401, 403, 503])('separates expired credentials, refused reads and temporary failures (%d)', async status => {
  await grant();
  result = async () => Response.json({ message: '上游私有内容' }, { status });
  const reply = await read('gitee', repo);
  expect(reply.statusCode, reply.body).toBe(status);
  expect(reply.body).not.toMatch(/上游私有内容|synthetic-test-1/u);
  const entries = (await server.inject('/api/connectors')).json().connectors;
  expect(entries.find((e: { id: string }) => e.id === 'gitee').install.status)
    .toBe(status === 401 ? 'needs_reauth' : 'connected');
});

it.each(['revoke', 'reconnect'])('drops late checks after %s without expiring a replacement account', async action => {
  await grant();
  let notify!: () => void;
  let resume!: (response: Response) => void;
  const started = new Promise<void>(resolve => { notify = resolve; });
  result = () => new Promise<Response>(resolve => { resume = resolve; notify(); });
  const pending = read('gitee', repo).then(response => response);
  await started;
  if (action === 'revoke') await app.connectors.setGrant(botId, 'gitee', []);
  else await app.connectors.install('gitee', { token: 'synthetic-test-2' });
  resume(action === 'revoke' ? Response.json([{ title: '过时' }]) : Response.json({}, { status: 401 }));
  const reply = await pending;
  expect(reply.statusCode).toBe(409);
  expect(reply.body).not.toMatch(/过时|proof/u);
  const entries = (await server.inject('/api/connectors')).json().connectors;
  expect(entries.find((e: { id: string }) => e.id === 'gitee').install.status).toBe('connected');
});

it('does not return the last page of results if disconnection has started but has not finished', async () => {
  await grant();
  const authorization = { botId, ...app.connectors.binding('gitee') };
  result = async () => {
    app.store.put('connector-change', 'gitee', { kind: 'uninstall', connectionRevision: 1 });
    return Response.json([{ title: '过时' }]);
  };
  const pending = app.connectors.read('gitee', 'gitee_list_issues', { repo }, repo, undefined, authorization);
  await expect(pending).rejects.toThrow(DISCONNECT_PENDING);
  expect((await read('gitee', repo)).statusCode).toBe(409);
  expect(lookups).toHaveLength(1);
});

it('a resource lookup still reports an expired login for the current Feishu connection', async () => {
  await app.connectors.install('feishu', { app_id: APP_ID, app_secret: APP_SECRET, domain: 'feishu.cn' });
  const fetch = feishu.fetch;
  feishu.fetch = async (input, init) => String(input).includes('/im/v1/chats')
    ? Response.json({ code: 99991663 }) : fetch(input, init);
  const reply = await server.inject('/api/connectors/feishu/resources?revision=1');
  expect(reply.statusCode).toBe(401);
  expect(app.connectors.installed('feishu')?.status).toBe('needs_reauth');
});

it.each(['list', 'paste', 'grant', 'bulk'])('an old Feishu %s lookup cannot expire the new Lark connection', async action => {
  const install = (domain: string) => app.connectors.install('feishu', { app_id: APP_ID, app_secret: APP_SECRET, domain });
  await install('feishu.cn');
  const chat = 'chat:oc_1';
  let signal!: () => void;
  let complete!: (value: Response) => void;
  const started = new Promise<void>(resolve => { signal = resolve; });
  const fetch = feishu.fetch;
  feishu.fetch = async (input, init) => {
    if (!String(input).includes('/im/v1/chats')) return fetch(input, init);
    return new Promise<Response>(resolve => { complete = resolve; signal(); });
  };
  const url = '/api/connectors/feishu/resources';
  const lookup = async () => {
    if (action === 'list') return server.inject(url + '?revision=1');
    if (action === 'paste') return server.inject({
      method: 'POST', url: url + '/check', payload: { input: chat, expectedConnectionRevision: 1 },
    });
    return server.inject({
      method: 'PUT', url: `/api/bots/${botId}/connectors/feishu`,
      payload: { resources: action === 'bulk' ? [chat, 'page:' + DOC_ID] : [chat], expectedConnectionRevision: 1 },
    });
  };
  const pending = lookup();
  await started;
  await install('larksuite.com');
  complete(Response.json({ code: 99991663 }));
  const reply = await pending;
  expect(app.connectors.catalog().find(entry => entry.id === 'feishu')?.install).toMatchObject({ revision: 2, status: 'connected' });
  expect(reply.statusCode).toBe(409);
  expect(app.connectors.grant(botId, 'feishu')).toEqual([]);
});
