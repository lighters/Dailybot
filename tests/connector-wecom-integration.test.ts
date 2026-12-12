import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type AppOptions, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotDefinition } from '../src/contracts/domain.js';
import { EXTERNAL_ACTION, type ExternalAction } from '../src/connectors/framework/actions.js';
import { wecomCliPlugin } from '../src/connectors/plugins/wecom/index.js';
import { managedWecomFixture } from './fixtures/wecom/managed-cli.js';

const FAKE_CLI = fileURLToPath(new URL('./fixtures/wecom/fake-wecom-cli.mjs', import.meta.url));
const WAIT_MS = 10_000;
const SEND_PROMPT = '在项目群发消息：明天停会';
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

let dir: string;
let app: Application | undefined;
let seq = 0;
const results: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-wecom-e2e-'));
  results.length = 0;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function turn(message: ReturnType<typeof fauxAssistantMessage>): FauxResponseFactory {
  return async (context: Context) => {
    const last = context.messages.at(-1);
    if (last?.role === 'toolResult') results.push(last.content.map(p => (p.type === 'text' ? p.text : '')).join(''));
    return message;
  };
}
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  turn(fauxAssistantMessage(fauxToolCall(name, args, { id: `w-${seq++}` }), { stopReason: 'toolUse' }));
const say = (text: string) => turn(fauxAssistantMessage(fauxText(text)));

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-w',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

async function open(handle: FauxProviderHandle, setup: Pick<AppOptions, 'testWecomCliRelease' | 'connectorFetch'> = {}) {
  const dataDir = join(dir, 'app');
  const plugins = [wecomCliPlugin];
  app = await openApplication({ ...setup, dataDir, delayMs: 1, testProviders: [handle.provider], connectorPlugins: plugins });
  const server = await createHttpServer(app);
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  return { application: app, server, main, stateDir: (id: string) => join(dataDir, 'connector-state', id) };
}

function installWecom(server: Awaited<ReturnType<typeof createHttpServer>>) {
  return server.inject({ method: 'POST', url: '/api/connectors/wecom/install', payload: { fields: { program: FAKE_CLI } } });
}

async function sendCalls(stateDir: string): Promise<string[]> {
  const text = await readFile(join(stateDir, 'calls.jsonl'), 'utf8').catch(() => '');
  return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line).command);
}

async function readProofs(application: Application, botId: string, resource: string) {
  const appSource = { connectorId: 'wecom', resource, revision: 1 };
  const task = application.tasks.send(botId, '核对所选内容', `read-${seq++}`, { appSource });
  await application.waitForTask(task.taskId, WAIT_MS);
  return application.tasks.steps(task.taskId).map(step => step.appRead);
}

describe('WeCom connector end to end', () => {
  it('checks a granted document or sheet directory on demand without returning contents or invoking a model', async () => {
    const { application, server, main, stateDir } = await open(fake());
    const state = stateDir('wecom');
    const doc = 'page:doc_1';
    const sheet = 'page:sheet_1';
    const chat = 'chat:wr_group_1';
    const probe = (resource: string) => server.inject({
      method: 'POST', url: `/api/bots/${main.botId}/connectors/read-check`,
      payload: { connectorId: 'wecom', resource, revision: 1 },
    });
    const configure = (content: object) => writeFile(join(state, 'scenario.json'), JSON.stringify({
      responses: { 'doc contents get': content, 'sheet workbook get': { sheets: [{ name: '敏感标题', sheet_id: 's1' }] } },
    }));
    try {
      expect((await installWecom(server)).statusCode).toBe(200);
      await application.connectors.setGrant(main.botId, 'wecom', [doc, sheet, chat, 'mailbox:me']);
      const before = await sendCalls(state);
      expect((await probe(chat)).statusCode).toBe(400);
      expect((await probe('mailbox:me')).statusCode).toBe(400);
      expect(await sendCalls(state)).toEqual(before);
      await configure({ content: '内部纪要' });
      const ok = await probe(doc);
      expect(ok.statusCode, ok.body).toBe(200);
      expect(ok.json().proof).toEqual({ status: 'read', target: '文档正文', url: 'https://doc.weixin.qq.com/doc/doc_1' });
      expect(ok.body).not.toContain('内部纪要');
      const listed = await probe(sheet);
      expect(listed.json().proof).toEqual({
        status: 'read', target: '工作表目录', count: 1, url: 'https://doc.weixin.qq.com/sheet/sheet_1',
      });
      expect(listed.body).not.toContain('敏感标题');
      const calls = (await sendCalls(state)).slice(before.length);
      expect(calls.filter(cmd => /^(?:doc|sheet|message) /u.test(cmd))).toEqual(['doc contents get', 'sheet workbook get']);
      await configure({ file_path: join(state, 'tmp', 'missing.md') });
      expect((await probe(doc)).json().proof).toEqual({ status: 'failed', target: '文档正文' });
      await configure({ errcode: 851008 });
      const denied = await probe(doc);
      expect(denied.statusCode).toBe(403);
      expect(denied.body).toContain('无需重新扫码');
      await configure({ content: '  ' });
      expect((await probe(doc)).json().proof).toEqual({ status: 'empty', target: '文档正文' });
      expect(application.tasks.chat(main.botId)).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it('an unauthorized wecom-cli install is refused with the scan-in instructions and saves nothing', async () => {
    const { server, stateDir } = await open(fake());
    await mkdir(stateDir('wecom'), { recursive: true });
    await writeFile(join(stateDir('wecom'), 'scenario.json'), JSON.stringify({ auth: 'unauthorized' }));
    const install = await installWecom(server);
    expect(install.statusCode).toBe(401);
    expect(install.json().error).toContain('扫码登录');
    const catalog = await server.inject({ method: 'GET', url: '/api/connectors' });
    const entries: { id: string; install?: unknown }[] = catalog.json().connectors;
    expect(entries.find(entry => entry.id === 'wecom')).toMatchObject({ id: 'wecom' });
    expect(entries.find(entry => entry.id === 'wecom')?.install).toBeUndefined();
    await server.close();
  });

  it('walks the disk cursors once per save and never tries to grant an unlisted document via the first page again', async () => {
    const { application, server, main, stateDir } = await open(fake());
    const state = stateDir('wecom');
    const url = `/api/bots/${main.botId}/connectors/wecom`;
    const save = (resources: string[]) => server.inject({ method: 'PUT', url, payload: { resources } });
    const trail = async () => (await readFile(join(state, 'calls.jsonl'), 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line)).filter(row => row.command === 'disk files list').map(row => row.body.cursor ?? '');
    const page = (docid: string, cursor?: string) => ({
      files: [{ type: 'word', file_name: docid, docid }], has_more: Boolean(cursor), next_cursor: cursor,
    });
    const byCursor = {
      '': page('first', 'opaque-b'), 'opaque-b': page('middle', 'opaque-c'),
      'opaque-c': page('target', 'opaque-d'), 'opaque-d': page('last'),
    };
    try {
      expect((await installWecom(server)).statusCode).toBe(200);
      await writeFile(join(state, 'scenario.json'), JSON.stringify({ responses: { 'disk files list': { byCursor } } }));
      const granted = ['account:calendar', 'page:middle', 'page:target'];
      const result = await save(granted);
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json().titles['page:target']).toBe('文档 · target');
      expect(result.body).not.toContain('opaque-');
      const cursors = ['', 'opaque-b', 'opaque-c'];
      expect(await trail()).toEqual(cursors);

      const refused = await save([...granted, 'page:old', 'page:missing']);
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error).toContain('重新选择');
      expect(refused.body).not.toMatch(/opaque-|page:missing/u);
      expect(application.connectors.grant(main.botId, 'wecom')).toEqual(granted);
      expect(await trail()).toEqual([...cursors, ...cursors, 'opaque-d']);

      const before = await sendCalls(state);
      expect((await save(['account:calendar'])).statusCode).toBe(200);
      expect((await save([])).statusCode).toBe(200);
      expect(await sendCalls(state)).toEqual(before);
    } finally {
      await server.close();
    }
  });

  it('checks recent links using metadata, rechecks on save, reads only the chosen file, then revokes offline', async () => {
    const handle = fake();
    handle.appendResponses([
      call('wecom_read_doc', { page: 'page:doc_1' }),
      call('wecom_read_sheet', { page: 'page:sheet_1' }),
      say('已核对'),
    ]);
    const { application, server, main, stateDir } = await open(handle);
    const state = stateDir('wecom');
    const resources = '/api/connectors/wecom/resources';
    const url = `/api/bots/${main.botId}/connectors/wecom`;
    const configure = (responses: Record<string, unknown>) => writeFile(join(state, 'scenario.json'), JSON.stringify({ responses }));
    const save = (ids: string[]) => server.inject({ method: 'PUT', url, payload: { resources: ids } });
    const chatDenied = { 'message aibot sessions list': { errcode: 851008, errmsg: 'private diagnostic' } };
    try {
      expect((await installWecom(server)).statusCode).toBe(200);
      await configure(chatDenied);
      const listed = await server.inject({ method: 'GET', url: resources });
      expect(listed.statusCode, listed.body).toBe(200);
      expect(listed.json()).toMatchObject({ warnings: [expect.stringContaining('最近会话')] });
      expect(listed.body).not.toContain('private diagnostic');
      expect(application.connectors.installed('wecom')?.status).toBe('connected');

      const input = 'https://doc.weixin.qq.com/doc/doc_1?scode=private-share#location';
      const picked = await server.inject({ method: 'POST', url: resources + '/check', payload: { input } });
      expect(picked.statusCode, picked.body).toBe(200);
      expect(picked.json().resource).toMatchObject({ id: 'page:doc_1', name: '文档 · 周报' });
      expect(picked.body).not.toContain('private-share');
      expect(application.connectors.grant(main.botId, 'wecom')).toEqual([]);
      await configure({ ...chatDenied, 'disk files list': { files: [] } });
      expect((await save(['page:doc_1'])).statusCode).toBe(400);
      expect(application.connectors.grant(main.botId, 'wecom')).toEqual([]);
      await configure({ ...chatDenied, 'doc contents get': { name: '周报', url: input, content: '本周完成：接入企业微信' } });
      const granted = await save(['page:doc_1']);
      expect(granted.statusCode, granted.body).toBe(200);
      const view = { resources: ['page:doc_1'], titles: { 'page:doc_1': '文档 · 周报' }, writable: [] };
      expect(granted.json()).toEqual(view);
      expect((await server.inject({ method: 'GET', url })).json()).toEqual(view);
      const calls = await readFile(join(state, 'calls.jsonl'), 'utf8');
      expect(calls).not.toMatch(/private-share|doc contents get|sheet workbook get|message aibot send/u);

      const task = application.tasks.send(main.botId, '读取已授权的周报', `we-${seq++}`);
      await application.waitForTask(task.taskId, WAIT_MS);
      expect(results[0]).toContain('本周完成：接入企业微信');
      expect(results[0]).toContain('https://doc.weixin.qq.com/doc/doc_1');
      expect(results[0]).not.toContain('private-share');
      expect(results[1]).toContain('没有授权给当前助手');
      const before = await sendCalls(state);
      expect(before.filter(command => command === 'doc contents get')).toHaveLength(1);
      expect(before).not.toContain('sheet workbook get');
      await configure({ 'disk files list': { errcode: 853004 } });
      expect((await save([])).json()).toEqual({ resources: [], titles: {}, writable: [] });
      expect(await sendCalls(state)).toEqual(before);
      expect((await server.inject({ method: 'GET', url: resources })).statusCode).toBe(401);
      expect(application.connectors.installed('wecom')?.status).toBe('needs_reauth');
    } finally {
      await server.close();
    }
  });

  it('uses a sheet found without disk access as the only source for one message while retaining other grants', async () => {
    const handle = fake();
    handle.appendResponses([
      call('wecom_read_doc', { page: 'page:doc_1' }),
      call('wecom_read_sheet', { page: 'page:sheet_1' }),
      call('wecom_read_sheet', { page: 'page:sheet_1', sheet: 's1', range: 'A1:B2' }),
      say('已核对排期'),
    ]);
    const { application, server, main, stateDir } = await open(handle);
    const docs = [
      { doc_type: 'doc', doc_name: '周报', docid: 'doc_1' },
      { doc_type: 'sheet', doc_name: '排期表', docid: 'sheet_1', url: 'https://doc.weixin.qq.com/sheet/sheet_1?scode=private-share' },
    ];
    try {
      expect((await installWecom(server)).statusCode).toBe(200);
      const responses = {
        'disk files list': { errcode: 851008 },
        'doc search': { docs },
        'sheet workbook get': { sheets: [{ sheet_id: 's1', name: '本月排期', range: 'A1:C20' }] },
      };
      await writeFile(join(stateDir('wecom'), 'scenario.json'), JSON.stringify({ responses }));
      const check = await server.inject({
        method: 'POST', url: '/api/connectors/wecom/resources/check', payload: { input: docs[1].url },
      });
      expect(check.statusCode, check.body).toBe(200);
      expect(check.json().resource).toMatchObject({ id: 'page:sheet_1', name: '表格 · 排期表' });
      expect(check.body).not.toContain('private-share');
      const resources = ['page:doc_1', 'page:sheet_1', 'chat:wr_group_1'];
      const grant = await server.inject({
        method: 'PUT', url: `/api/bots/${main.botId}/connectors/wecom`, payload: { resources },
      });
      expect(grant.statusCode, grant.body).toBe(200);
      expect(grant.json().writable).toEqual(['chat:wr_group_1']);
      const before = await sendCalls(stateDir('wecom'));
      expect(before).not.toContain('sheet workbook get');
      const appSource = { connectorId: 'wecom', resource: check.json().resource.id, revision: 1 };
      const posted = await server.inject({
        method: 'POST', url: `/api/bots/${main.botId}/messages`,
        payload: { requestId: 'sheet-only', content: '核对所选表格的排期', appSource },
      });
      expect(posted.statusCode, posted.body).toBe(202);
      expect(posted.json().appSourceReceipt).toMatchObject({ title: '表格 · 排期表', wecomPage: 'sheet' });
      await application.waitForTask(posted.json().taskId, WAIT_MS);
      expect(results[0]).toContain('没有授权给当前助手');
      expect(results[1]).toContain('本月排期');
      expect(results[2]).toContain('接入,张三');
      const steps = application.tasks.steps(posted.json().taskId);
      const url = 'https://doc.weixin.qq.com/sheet/sheet_1';
      expect(steps.map(step => step.appRead)).toEqual([
        undefined, // The attempted document read was outside this message's scope.
        { status: 'read', target: '工作表目录', count: 1, url },
        { status: 'read', target: '单元格数据', url },
      ]);
      for (const value of ['本月排期', '张三', 'private-share']) expect(JSON.stringify(steps)).not.toContain(value);
      expect((await sendCalls(stateDir('wecom'))).slice(before.length)).toEqual(['sheet workbook get', 'sheet cells get']);
      expect(application.connectors.grant(main.botId, 'wecom')).toEqual(resources);
    } finally {
      await server.close();
    }
  });

  it('reads a granted doc, and sends to a granted chat only after the card is confirmed, once', async () => {
    const handle = fake();
    handle.appendResponses([
      call('wecom_read_doc', { page: 'page:doc_1' }),
      // A granted page id is not a chat: the send tool only takes its own kind.
      call('wecom_send_message', { chat: 'page:doc_1', text: '明天停会', instruction: SEND_PROMPT }),
      call('wecom_send_message', { chat: 'chat:wr_group_1', text: '明天停会', instruction: SEND_PROMPT }),
      say('已生成确认卡'),
    ]);
    const { application, server, main, stateDir } = await open(handle);
    const install = await installWecom(server);
    expect(install.statusCode, install.body).toBe(200);
    const grant = await server.inject({
      method: 'PUT',
      url: `/api/bots/${main.botId}/connectors/wecom`,
      payload: { resources: ['chat:wr_group_1', 'page:doc_1'] },
    });
    expect(grant.statusCode, grant.body).toBe(200);

    const task = application.tasks.send(main.botId, SEND_PROMPT, `we-${seq++}`);
    await application.waitForTask(task.taskId, WAIT_MS);
    expect(results[0]).toContain('本周完成：接入企业微信');
    expect(results[1]).toContain('没有授权给当前助手');
    expect(await sendCalls(stateDir('wecom'))).not.toContain('message aibot send');

    const cards = application.proposals.listForTask(task.taskId);
    expect(cards).toHaveLength(1);
    const [card] = cards;
    expect(card).toMatchObject({ tool: 'connector_write', status: 'pending' });
    const confirm = () => server.inject({ method: 'POST', url: `/api/proposals/${card.proposalId}/confirm`, payload: { requestId: 'r1' } });
    expect((await confirm()).json()).toMatchObject({ status: 'confirmed' });
    expect((await confirm()).statusCode).toBe(200);
    expect((await sendCalls(stateDir('wecom'))).filter(command => command === 'message aibot send')).toHaveLength(1);
    // WeCom returns no message id: the receipt is empty but still a recorded success.
    const actions = application.store.list<ExternalAction>(EXTERNAL_ACTION);
    expect(actions.map(action => [action.status, action.receipt])).toEqual([['succeeded', { id: '', url: '' }]]);
    await server.close();
  });

  it('a long doc the CLI saves under its state directory reaches the model through the host, and the file is gone', async () => {
    const handle = fake();
    handle.appendResponses([call('wecom_read_doc', { page: 'page:doc_1' }), say('读完了')]);
    const { application, server, main, stateDir } = await open(handle);
    expect((await installWecom(server)).statusCode).toBe(200);
    const grant = { method: 'PUT' as const, url: `/api/bots/${main.botId}/connectors/wecom`, payload: { resources: ['page:doc_1'] } };
    expect((await server.inject(grant)).statusCode).toBe(200);
    const saves = { file: 'tmp/doc_1.md', text: '写在文件里的长正文' };
    const doc = { name: '长文', url: 'https://doc.weixin.qq.com/doc/doc_1', file_path: '$FILE', saves };
    await writeFile(join(stateDir('wecom'), 'scenario.json'), JSON.stringify({ responses: { 'doc contents get': doc } }));

    const task = application.tasks.send(main.botId, '读一下长文', `we-${seq++}`);
    await application.waitForTask(task.taskId, WAIT_MS);
    expect(results[0]).toContain('写在文件里的长正文');
    expect(results[0]).not.toContain(stateDir('wecom'));
    await expect(readFile(join(stateDir('wecom'), 'tmp', 'doc_1.md'))).rejects.toThrow();
    await server.close();
  });

  it('distinguishes an unreadable saved body, an empty body and partial mail without parsing the CLI notice', async () => {
    const handle = fake();
    const page = 'page:doc_1';
    const mailbox = 'mailbox:me';
    handle.appendResponses([
      call('wecom_read_doc', { page }), say('已读完'),
      call('wecom_read_doc', { page }), say('已读完'),
      call('wecom_read_doc', { page }), say('已读完'),
      call('wecom_search_mail', { mailbox, keywords: ['内部关键词'] }),
      call('wecom_read_mail', { mailbox, mail_ids: ['mail-a', 'mail-b', 'mail-c'] }), say('已读完'),
    ]);
    const { application, server, main, stateDir } = await open(handle);
    try {
      expect((await installWecom(server)).statusCode).toBe(200);
      await application.connectors.setGrant(main.botId, 'wecom', [page, mailbox]);
      const read = async (resource: string, responses: object) => {
        await writeFile(join(stateDir('wecom'), 'scenario.json'), JSON.stringify({ responses }));
        return readProofs(application, main.botId, resource);
      };
      const file_path = join(stateDir('wecom'), 'tmp', 'missing.md');
      const failed = await read(page, { 'doc contents get': { file_path } });
      expect(failed).toEqual([{ status: 'failed', target: '文档正文' }]);
      expect(results[0]).toContain('没有读到');
      expect(await read(page, { 'doc contents get': { content: '  ' } })).toEqual([{ status: 'empty', target: '文档正文' }]);
      const content = JSON.parse(results[0]).items[0].content; // Identical text from a real body is just text.
      const doc = await read(page, { 'doc contents get': { content, url: 'https://other.test/?scode=secret' } });
      expect(doc).toEqual([{ status: 'read', target: '文档正文', url: 'https://doc.weixin.qq.com/doc/doc_1' }]);
      const mail = await read(mailbox, { 'mail get': { mail_list: [{ content: '内部正文' }, { errcode: 42 }, { file_path }] } });
      expect(mail).toEqual([
        { status: 'read', target: '邮件列表', count: 1 },
        { status: 'read', target: '邮件详情', count: 1, truncated: true },
      ]);
      for (const result of results) expect(JSON.parse(result)).not.toHaveProperty('coverage');
    } finally {
      await server.close();
    }
  });

  it('records only counts for each selected account area, never names, search terms, notes or record URLs', async () => {
    const handle = fake();
    const meetings = 'account:meetings';
    const calendar = 'account:calendar';
    const contacts = 'account:contacts';
    const times = { begin_time: '2026-10-22 00:00:00', end_time: '2026-10-24 00:00:00' };
    handle.appendResponses([
      call('wecom_list_meetings', { account: meetings, ...times }),
      call('wecom_get_meetings', { account: meetings, meeting_ids: ['mt1'] }), say('会议信息'),
      call('wecom_list_schedules', { account: calendar, ...times }),
      call('wecom_get_schedules', { account: calendar, schedule_ids: ['s1'] }), say('日程信息'),
      call('wecom_search_contacts', { account: contacts, keywords: ['张三'] }), say('联系人'),
    ]);
    const { application, server, main } = await open(handle);
    try {
      expect((await installWecom(server)).statusCode).toBe(200);
      await application.connectors.setGrant(main.botId, 'wecom', [meetings, calendar, contacts]);
      const read = (resource: string) => readProofs(application, main.botId, resource);
      expect(await read(meetings)).toEqual([
        { status: 'read', target: '会议列表', count: 2 }, { status: 'read', target: '会议详情', count: 1 },
      ]);
      expect(await read(calendar)).toEqual([
        { status: 'read', target: '日程列表', count: 1 }, { status: 'read', target: '日程详情', count: 1 },
      ]);
      expect(await read(contacts)).toEqual([{ status: 'read', target: '通讯录', count: 1 }]);
    } finally {
      await server.close();
    }
  });

  it('distinguishes missing meeting and calendar details from duplicate requests without sending coverage to the model', async () => {
    const handle = fake();
    const meetings = 'account:meetings';
    const calendar = 'account:calendar';
    // The fake CLI returns one meeting and one schedule for every detail request.
    handle.appendResponses([
      call('wecom_get_meetings', { account: meetings, meeting_ids: ['mt1', 'mt2'] }), say('会议'),
      call('wecom_get_schedules', { account: calendar, schedule_ids: ['s1', 's2'] }), say('日程'),
      call('wecom_get_schedules', { account: calendar, schedule_ids: ['s1', 's1'] }), say('同一项'),
    ]);
    const { application, server, main } = await open(handle);
    try {
      expect((await installWecom(server)).statusCode).toBe(200);
      await application.connectors.setGrant(main.botId, 'wecom', [meetings, calendar]);
      const read = (resource: string) => readProofs(application, main.botId, resource);
      const meeting = await read(meetings);
      const schedule = await read(calendar);
      const repeated = await read(calendar);
      expect([...meeting, ...schedule, ...repeated]).toEqual([
        { status: 'read', target: '会议详情', count: 1, truncated: true },
        { status: 'read', target: '日程详情', count: 1, truncated: true },
        { status: 'read', target: '日程详情', count: 1 },
      ]);
      expect(results).toHaveLength(3);
      for (const result of results) expect(JSON.parse(result)).not.toHaveProperty('coverage');
    } finally {
      await server.close();
    }
  });

  it('requires confirmation before one verified download and continues to the QR without another start', async () => {
    const fixture = await managedWecomFixture(dir);
    const { application, server, stateDir } = await open(fake(), {
      connectorFetch: fixture.fetcher, testWecomCliRelease: fixture.release,
    });
    const login = '/api/connectors/wecom/login';
    const start = (installOfficialCli?: boolean) =>
      server.inject({ method: 'POST', url: login, payload: { fields: {}, installOfficialCli } });
    try {
      const offer = await start();
      expect(offer.statusCode, offer.body).toBe(502);
      expect(offer.json()).toMatchObject({ code: 'WECOM_CLI_SETUP_REQUIRED' });
      const custom = await server.inject({
        method: 'POST', url: login, payload: { fields: { program: join(dir, 'wrong-cli') }, installOfficialCli: true },
      });
      expect(custom.statusCode).toBe(400);
      expect(fixture.requests).toEqual([]);
      const approved = await start(true);
      expect(approved.statusCode, approved.body).toBe(200);
      expect(fixture.requests).toEqual([fixture.release.url]);
      await vi.waitFor(() => expect(application.connectors.loginView('wecom').state).toBe('waiting_for_scan'), { timeout: WAIT_MS });
      const qr = await server.inject({ method: 'GET', url: `${login}/qr` });
      expect(qr.statusCode).toBe(200);
      expect(qr.headers['content-type']).toBe('image/png');
      const generations = join(stateDir('wecom'), 'generations');
      const [generation] = await readdir(generations);
      await writeFile(join(generations, generation, 'auth', 'scanned'), '');
      // The user can start a new login when the previous QR has finished cleanup and the UI shows done.
      await vi.waitFor(() => {
        expect(application.connectors.loginView('wecom').state).toBe('done');
        expect(application.connectors.installed('wecom')?.status).toBe('connected');
      }, { timeout: WAIT_MS });
      expect((await start()).statusCode).toBe(200);
      expect(fixture.requests).toEqual([fixture.release.url]);
    } finally {
      await server.inject({ method: 'DELETE', url: login });
      await server.close();
    }
  });

  it('lets a reopened form read installation progress and its failure without another download', async () => {
    const fixture = await managedWecomFixture(dir);
    let markDownload!: () => void;
    let release!: (response: Response) => void;
    const downloaded = new Promise<void>(resolve => { markDownload = resolve; });
    const response = new Promise<Response>(resolve => { release = resolve; });
    const { server } = await open(fake(), {
      testWecomCliRelease: fixture.release,
      connectorFetch: () => { markDownload(); return response; },
    });
    const login = '/api/connectors/wecom/login';
    const reading = new Promise<void>(resolve => {
      server.addHook('onRequest', async request => {
        if (request.method === 'GET' && request.url === login) setImmediate(resolve);
      });
    });
    const start = Promise.resolve(server.inject({ method: 'POST', url: login, payload: { fields: {}, installOfficialCli: true } }));
    try {
      await downloaded;
      const status = Promise.resolve(server.inject({ method: 'GET', url: login }));
      await reading;
      release(new Response(null, { status: 503 }));
      expect((await status).json()).toMatchObject({ state: 'installing', qr: false });
      expect((await start).statusCode).toBe(502);
      const failed = await server.inject({ method: 'GET', url: login });
      expect(failed.json()).toMatchObject({ state: 'failed', qr: false, message: expect.stringContaining('安装失败') });
    } finally {
      release(new Response(null, { status: 503 }));
      await server.close();
    }
  });

  it('closes the keep-alive connection when host shutdown interrupts an approved installation', async () => {
    const fixture = await managedWecomFixture(dir);
    let markDownload!: () => void;
    const downloading = new Promise<void>(resolve => { markDownload = resolve; });
    const { application, server } = await open(fake(), {
      testWecomCliRelease: fixture.release,
      connectorFetch: async () => {
        markDownload();
        return new Response(new ReadableStream<Uint8Array>());
      },
    });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    const login = fetch(`${address}/api/connectors/wecom/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', connection: 'keep-alive' },
      body: JSON.stringify({ fields: {}, installOfficialCli: true }),
      signal: AbortSignal.timeout(WAIT_MS),
    });
    try {
      await Promise.race([downloading, login.then(() => { throw new Error('扫码请求在开始下载前结束'); })]);
      const closing = Promise.all([server.close(), application.connectors.close()]);
      const response = await login;
      await response.json();
      expect(response.status).toBe(503);
      expect(response.headers.get('connection')).toBe('close');
      await closing;
    } finally {
      server.server.closeAllConnections();
      await Promise.all([server.close(), application.connectors.close()]);
    }
  });

  it('reports a missing WeCom CLI to Settings without leaving a login or removing terminal state', async () => {
    const { server, stateDir } = await open(fake());
    const wecom = stateDir('wecom');
    const program = join(dir, 'missing-wecom-cli');
    await mkdir(wecom, { recursive: true });
    await writeFile(join(wecom, 'terminal-state'), 'keep');
    const login = '/api/connectors/wecom/login';
    try {
      const response = await server.inject({ method: 'POST', url: login, payload: { fields: { program } } });
      expect(response.statusCode, response.body).toBe(502);
      expect(response.json().error).toContain('未找到企业微信连接组件');
      expect(response.body).not.toContain(program);
      expect((await server.inject({ method: 'GET', url: login })).json()).toMatchObject({ state: 'idle', qr: false });
      expect(await readdir(join(wecom, 'generations'))).toEqual([]);
      expect(await readFile(join(wecom, 'terminal-state'), 'utf8')).toBe('keep');
    } finally {
      await server.close();
    }
  });

  it('reopening Settings during the CLI version check reads the same login once it is prepared', async () => {
    const { server } = await open(fake());
    const login = '/api/connectors/wecom/login';
    const program = join(dir, 'gated-wecom-cli.mjs');
    const ready = join(dir, 'probe-ready');
    const release = join(dir, 'release-probe');
    await writeFile(program, `#!${process.execPath}
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
if (process.argv[2] === '--version') {
  await writeFile(${JSON.stringify(ready)}, '');
  while (!existsSync(${JSON.stringify(release)})) await wait(20);
  console.log('wecom-cli 1.3.4');
} else {
  await import(${JSON.stringify(FAKE_CLI)});
}
`, { mode: 0o700 });
    const reading = new Promise<void>(resolve => {
      server.addHook('onRequest', async request => {
        if (request.method === 'GET' && request.url === login) setImmediate(resolve);
      });
    });
    const start = Promise.resolve(server.inject({ method: 'POST', url: login, payload: { fields: { program } } }));
    try {
      await vi.waitFor(() => readFile(ready), { timeout: WAIT_MS });
      const reopened = Promise.resolve(server.inject({ method: 'GET', url: login }));
      await reading;
      await writeFile(release, '');
      const started = await start;
      expect(started.statusCode, started.body).toBe(200);
      expect(['starting', 'waiting_for_scan']).toContain((await reopened).json().state);
    } finally {
      await writeFile(release, '');
      await server.inject({ method: 'DELETE', url: login });
      await server.close();
    }
  });

  it('logs in from Settings with the QR the CLI writes, served only to this computer, then saves the install', async () => {
    const { application, server, stateDir } = await open(fake());
    await mkdir(stateDir('wecom'), { recursive: true });
    await writeFile(join(stateDir('wecom'), 'scenario.json'), JSON.stringify({ auth: 'unauthorized' }));
    const login = '/api/connectors/wecom/login';
    const start = { method: 'POST' as const, url: login, payload: { fields: { program: FAKE_CLI } } };
    const approveInstall = { method: 'POST' as const, url: login, payload: { fields: {}, installOfficialCli: true } };
    const routes = [start, approveInstall, { method: 'GET' as const, url: login }, { method: 'GET' as const, url: `${login}/qr` }];

    // A paired phone on the LAN reaches the API, but not the login, the QR or the state directory's path.
    const dataDir = join(dir, 'app');
    const lan = await createHttpServer(application, { dataDir, bindHost: '0.0.0.0', allowedHosts: ['192.168.1.8'] });
    const { secret } = JSON.parse(await readFile(join(dataDir, 'device-pairing.json'), 'utf8')) as { secret: string };
    const headers = { host: '192.168.1.8:4317', origin: 'http://192.168.1.8:4317' };
    const pair = { method: 'POST' as const, url: '/api/devices/pair', headers, payload: { secret } };
    const paired = await lan.inject({ ...pair, remoteAddress: '192.168.1.20' });
    const phone = { remoteAddress: '192.168.1.20', headers: { ...headers, cookie: String(paired.headers['set-cookie']).split(';')[0] } };
    for (const route of [...routes, { method: 'DELETE' as const, url: login }]) {
      const reply = await lan.inject({ ...route, ...phone });
      expect(reply.statusCode).toBe(403);
      expect(reply.json().error).toContain('这台电脑上');
    }
    const remote = await lan.inject({ method: 'GET', url: '/api/connectors', ...phone });
    expect(remote.statusCode, remote.body).toBe(200);
    expect(remote.body).not.toContain(stateDir('wecom'));
    await lan.close();
    const local: { id: string; login?: unknown }[] = (await server.inject({ method: 'GET', url: '/api/connectors' })).json().connectors;
    expect(local.find(entry => entry.id === 'wecom')?.login).toEqual({
      stateDir: stateDir('wecom'),
      terminal: `WECOM_CLI_CONFIG_DIR=${stateDir('wecom')} wecom-cli auth init`,
    });

    const started = await server.inject(start);
    expect(started.statusCode, started.body).toBe(200);
    expect((await server.inject(start)).statusCode).toBe(409);
    const view = async () => (await server.inject({ method: 'GET', url: login })).json();
    const until = async (state: string) => {
      const deadline = Date.now() + WAIT_MS;
      while ((await view()).state !== state && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    };
    await until('waiting_for_scan');
    const qr = await server.inject({ method: 'GET', url: `${login}/qr` });
    expect(qr.statusCode).toBe(200);
    expect(qr.headers).toMatchObject({ 'content-type': 'image/png', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    expect(qr.rawPayload.subarray(1, 4).toString('ascii')).toBe('PNG');
    const generations = join(stateDir('wecom'), 'generations');
    const [generation] = await readdir(generations);
    const active = join(generations, generation);
    const calls = (await readFile(join(active, 'auth', 'calls.jsonl'), 'utf8')).trim().split('\n');
    const qrFile = join(active, 'login-qr.png');
    expect(calls.map(line => JSON.parse(line).args)).toContainEqual(
      ['auth', 'init', '--noninteractive', '--no-browser', '--output-qrcode', qrFile]
    );

    await writeFile(join(active, 'auth', 'scanned'), '');
    await until('done');
    expect(await view()).toMatchObject({ state: 'done', qr: false });
    expect((await server.inject({ method: 'GET', url: `${login}/qr` })).statusCode).toBe(404);
    expect(application.connectors.installed('wecom')).toMatchObject({ status: 'connected', settings: { program: FAKE_CLI } });
    await server.close();
  });

  it('a calendar grant reads schedules but not meetings or contacts, and a mailbox grant reads none of them', async () => {
    const handle = fake();
    const window = { begin_time: '2026-10-22 00:00:00', end_time: '2026-10-23 23:59:59' };
    handle.appendResponses([
      call('wecom_list_meetings', { account: 'mailbox:me', ...window }),
      call('wecom_list_meetings', { account: 'account:calendar', ...window }),
      call('wecom_search_contacts', { account: 'account:calendar', keywords: ['张三'] }),
      call('wecom_list_meetings', { account: 'account:meetings', ...window }),
      call('wecom_list_schedules', { account: 'account:calendar', ...window }),
      say('好的'),
    ]);
    const { application, server, main, stateDir } = await open(handle);
    expect((await installWecom(server)).statusCode).toBe(200);
    const grant = (resources: string[]) =>
      server.inject({ method: 'PUT', url: `/api/bots/${main.botId}/connectors/wecom`, payload: { resources } });
    expect((await grant(['mailbox:me', 'account:calendar'])).statusCode).toBe(200);

    const task = application.tasks.send(main.botId, '我今天有哪些安排', `we-${seq++}`);
    await application.waitForTask(task.taskId, WAIT_MS);
    expect(results[0]).toContain('没有授权给当前助手');
    expect(results[1]).toContain('我的会议（含纪要与待办）没有授权给当前助手');
    expect(results[2]).toContain('通讯录（按姓名查人）没有授权给当前助手');
    expect(results[3]).toContain('没有授权给当前助手');
    expect(results[4]).toContain('站会');
    const commands = await sendCalls(stateDir('wecom'));
    expect(commands).not.toContain('meeting list');
    expect(commands).not.toContain('contact users search');
    await server.close();
  });
});
