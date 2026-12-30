import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxProviderHandle } from '@earendil-works/pi-ai/providers/faux';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { feishuPlugin } from '../src/connectors/plugins/feishu/index.js';
import { wecomCliPlugin } from '../src/connectors/plugins/wecom/index.js';
import type { AppSource } from '../src/contracts/app-source.js';
import type { MeetingComparison } from '../src/contracts/meeting-evidence.js';
import { workMaterial } from '../src/contracts/work-material.js';
import { workLink } from '../src/contracts/work-link.js';
import { APP_ID, APP_SECRET, DOC_ID, FakeFeishu, WIKI_DOC_ID } from './fixtures/fake-feishu.js';

const action = '## 例会纪要\n- 行动项：清单｜负责人：小禾｜期限：周四';
const quote = '清单顺延至周四，仍由小禾负责。';
const old = '由小禾在周三前提交清单。';
const secret = '无关敏感段落。';
const wecom = { connectorId: 'wecom', resource: 'page:doc_1', revision: 1 };
const feishu = { connectorId: 'feishu', resource: 'page:' + DOC_ID, revision: 1 };
const other = { ...feishu, resource: 'page:' + WIKI_DOC_ID };
const matched = { text: true, owner: true, due: true };
const pending = { text: false, owner: false, due: false };
let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;
let botId: string;
let model: FauxProviderHandle;
let fake: FakeFeishu;
let revision: number | undefined;
let current: string;
let remoteError: number | undefined;
let afterDoc: (() => Promise<void>) | undefined;
const state = () => join(dir, 'connector-state', 'wecom');
const wecomFile = (content: string, extra = {}) => writeFile(join(state(), 'scenario.json'), JSON.stringify({
  responses: { 'doc contents get': { version: 3, url: 'https://doc.weixin.qq.com/doc/doc_1?scode=private', content, ...extra } },
}));
const calls = () => readFile(join(state(), 'calls.jsonl'), 'utf8');
const tool = (name: string, args: Record<string, string>) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-minutes-'));
  fake = new FakeFeishu();
  current = secret + quote;
  revision = 12;
  remoteError = undefined;
  afterDoc = undefined;
  model = fauxProvider({ provider: 'fake-minutes', models: [{ id: 'm1', reasoning: false, contextWindow: 128_000 }] });
  app = await openApplication({
    dataDir: dir, delayMs: 1, testProviders: [model.provider], connectorPlugins: [wecomCliPlugin, feishuPlugin],
    connectorFetch: async (input, init) => {
      const result = await fake.fetch(input, init);
      const path = new URL(input).pathname;
      if (remoteError && path.endsWith('/raw_content')) return Response.json({ code: remoteError, msg: secret });
      if (path.endsWith('/documents/' + DOC_ID)) {
        return Response.json({ code: 0, data: { document: { document_id: DOC_ID, title: '周报', revision_id: revision } } });
      }
      if (path.endsWith('/raw_content')) {
        await afterDoc?.();
        return Response.json({ code: 0, data: { content: path.includes(DOC_ID) ? current : old } });
      }
      return result;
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

async function installWecom() {
  await mkdir(state(), { recursive: true });
  const program = fileURLToPath(new URL('./fixtures/wecom/fake-wecom-cli.mjs', import.meta.url));
  await app.connectors.install('wecom', { program });
  await app.connectors.setGrant(botId, 'wecom', [wecom.resource, 'account:meetings']);
}

async function installFeishu(domain = 'feishu.cn') {
  await app.connectors.install('feishu', { app_id: APP_ID, app_secret: APP_SECRET, domain });
  await app.connectors.setGrant(botId, 'feishu', [feishu.resource, other.resource]);
}

async function deliver(id: string, source?: AppSource, reply = action, useTool = true) {
  if (source && useTool) model.appendResponses([tool(source.connectorId + '_read_doc', {
    page: source.resource, ...(source.connectorId === 'wecom' ? { format: 'markdown' } : {}),
  })]);
  model.appendResponses([fauxAssistantMessage(reply)]);
  const sent = await server.inject({
    method: 'POST', url: '/api/bots/' + botId + '/messages', payload: { requestId: id, content: '整理周会行动项', appSource: source },
  });
  expect(sent.statusCode, sent.body).toBe(202);
  const { taskId } = sent.json();
  await app.waitForTask(taskId);
  expect(app.tasks.get(taskId).status).toBe('succeeded');
  return taskId as string;
}

function inspect(taskId: string, compareTaskId?: string) {
  return server.inject({ method: 'POST', url: '/api/tasks/' + taskId + '/meeting-evidence', payload: { compareTaskId } });
}

async function review(taskId: string, previous?: string) {
  const result = await inspect(taskId, previous);
  expect(result.statusCode, result.body).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body).not.toMatch(/scode|无关敏感段落|principalKey|digest|contentHash|access_token/u);
  return result.json<MeetingComparison>();
}

it('re-reads only the selected WeCom document in its original format, then blocks a changed body and a revoked grant', async () => {
  await installWecom();
  await wecomFile(current);
  const taskId = await deliver('wecom', wecom);
  const metadata = JSON.stringify([app.tasks.steps(taskId), app.store.list('meeting-read'), app.store.eventsAfter(0)]);
  expect(metadata).not.toContain(secret);
  expect(metadata).not.toContain(quote);
  expect(metadata).not.toContain('scode');
  const exact = await review(taskId);
  expect(exact.sources).toMatchObject([{ service: '企业微信', state: 'exact', revision: 3 }]);
  expect(exact.rows[0]).toMatchObject({ match: matched, quotes: [{ text: quote, offset: secret.length }] });
  expect((await calls()).split('\n').filter(row => row.includes('doc contents get') && row.includes('markdown'))).toHaveLength(2);
  await wecomFile(current + '改稿。');
  const changed = await review(taskId);
  expect(changed.sources[0].state).toBe('changed');
  expect(changed.rows[0]).toMatchObject({ match: pending, quotes: [] });
  await app.connectors.setGrant(botId, 'wecom', []);
  const before = await calls();
  const refused = await inspect(taskId);
  expect(refused.statusCode).toBe(409);
  expect(refused.body).not.toContain(quote);
  expect(await calls()).toBe(before);
});

it('does not use invented citations, mismatched WeCom document identities or meetings metadata as a document read', async () => {
  await installWecom();
  await wecomFile(current, { url: 'https://doc.weixin.qq.com/doc/someone_else' });
  const invented = await deliver('invented', wecom, action + '\n已核实 [来源：v3]', false);
  const mismatch = await deliver('wrong', wecom);
  model.appendResponses([tool('wecom_list_meetings', {
    begin_time: '2026-10-22 00:00:00', end_time: '2026-10-24 00:00:00', account: 'account:meetings',
  })]);
  const metadata = await deliver('meta', { ...wecom, resource: 'account:meetings' }, action, false);
  const before = await calls();
  expect(app.tasks.steps(mismatch).find(step => step.appRead)?.appRead?.status).toBe('failed');
  for (const id of [invented, mismatch, metadata]) {
    const result = await review(id);
    expect(result.rows[0]).toMatchObject({ match: pending, quotes: [] });
  }
  expect(await calls()).toBe(before);
});

it.each(['feishu.cn', 'larksuite.com'])('compares two explicitly selected %s documents, never follows a newer revision', async domain => {
  await installFeishu(domain);
  const prior = await deliver('prior', other, action.replace('周四', '周三'));
  const task = await deliver('latest', feishu);
  fake.requests.length = 0;
  const first = await review(task);
  expect(first.choices.map(c => c.taskId)).toEqual([prior]);
  expect(fake.requests.join()).not.toContain(WIKI_DOC_ID);
  const result = await review(task, prior);
  expect(result.sources[0]).toMatchObject({ state: 'exact', service: domain === 'feishu.cn' ? '飞书' : 'Lark', revision: 12 });
  expect(result.previous?.sources[0].revision).toBeUndefined();
  expect(result.previous?.rows[0]).toMatchObject({ match: matched, quotes: [{ text: old }] });
  expect(result.rows[0]).toMatchObject({ match: matched, quotes: [{ text: quote }] });
  revision = 13;
  const changed = await review(task, prior);
  expect(changed.sources[0]).toMatchObject({ state: 'changed', revision: 12 });
  expect(changed.rows[0]).toMatchObject({ match: pending, quotes: [] });
  expect(changed.previous?.rows[0].quotes[0].text).toBe(old);
  await installFeishu(domain === 'feishu.cn' ? 'larksuite.com' : 'feishu.cn');
  const n = fake.requests.length;
  expect((await inspect(task)).statusCode).toBe(409);
  expect(fake.requests).toHaveLength(n);
});

it('never verifies truncated reads, guesses a missing revision or imports unselected sources', async () => {
  await installFeishu();
  app.workspace.addLibrary(botId, { title: '周报', content: quote, requestId: 'hidden' });
  current = quote + '其他。'.repeat(1500);
  revision = undefined;
  const task = await deliver('partial', feishu);
  const result = await review(task);
  expect(result.sources).toHaveLength(1);
  expect(result.sources[0].state).toBe('partial');
  expect(result.sources[0].revision).toBeUndefined();
  expect(result.rows[0].match).toEqual(pending);
});

it('refuses a recalled or different assistant’s task and discards a late response after revocation', async () => {
  await installFeishu();
  const prior = await deliver('prior', other);
  const task = await deliver('latest', feishu);
  const message = app.tasks.chat(botId).find(item => item.taskId === prior && item.role === 'user')!;
  await server.inject({ method: 'POST', url: '/api/bots/' + botId + '/messages/' + message.id + '/recall' });
  expect((await inspect(prior)).statusCode).toBe(404);
  expect((await inspect(task, prior)).statusCode).toBe(409);
  afterDoc = async () => { await app.connectors.setGrant(botId, 'feishu', []); };
  const response = await inspect(task);
  expect(response.statusCode).toBe(409);
  expect(response.body).not.toContain(quote);
});

async function useAttachment(id: string, content: string, reply = action, owner = botId, prompt = '请整理周会行动项') {
  const file = await app.library.attach(owner, { requestId: id, fileName: id + '.txt', content });
  model.appendResponses([fauxAssistantMessage(reply)]);
  const task = app.tasks.send(owner, prompt, id, { attachmentIds: [file.id], noteIds: [] });
  await app.waitForTask(task.taskId);
  expect(app.tasks.get(task.taskId).status).toBe('succeeded');
  return { taskId: task.taskId, fileId: file.id };
}

it('compares just a chosen earlier meeting attachment in the same chat and rechecks its archived version', async () => {
  const prior = await useAttachment('上周', old, action.replace('周四', '周三'));
  const other = app.bots.create({ name: '别的助手' }, 'other-chat').bot;
  const cross = await useAttachment('其他周会', quote, action, other.botId);
  const unrelated = await useAttachment('书单', quote, '书单', botId, '总结这份书单');
  const current = await useAttachment('这周', quote);
  const future = await useAttachment('下周', quote);
  // Long follow-up conversations after the current meeting must not push a usable earlier record out of view.
  for (let i = 0; i < 33; i++) {
    const id = 'later-' + i;
    app.store.put('task', id, { ...app.tasks.get(future.taskId), taskId: id, libraryContext: [], prompt: '打个招呼' });
  }
  const initial = await review(current.taskId);
  expect(initial.choices).toMatchObject([{ title: '上周.txt', taskId: prior.taskId }]);
  expect(initial.previous).toBeUndefined();
  const result = await review(current.taskId, prior.taskId);
  expect(result.rows[0].quotes[0].text).toBe(quote);
  expect(result.previous?.rows[0]).toMatchObject({ match: matched, quotes: [{ text: old }] });
  for (const wrong of [cross, unrelated, current, future]) {
    expect((await inspect(current.taskId, wrong.taskId)).statusCode).toBe(409);
  }
  app.store.remove('bot-library-rev', prior.fileId + ':1');
  expect((await inspect(current.taskId, prior.taskId)).statusCode).toBe(409);
  expect((await review(current.taskId)).choices).toEqual([]);
});

it('keeps manual, guest and truncated attachments pending even when an excerpt matches word for word', async () => {
  const link = workLink('https://team.feishu.cn/docx/' + 'D'.repeat(27))!;
  const guest = workMaterial(link, '访客', {
    title: '评审安排', body: quote, url: link.url, guest: true, capturedAt: new Date().toISOString(), truncated: true,
  });
  const supplied = workMaterial(link, '摘录', quote);
  const pr = workLink('https://gitee.com/acme/repo/pulls/123')!;
  const record = {
    title: '评审', body: quote, url: pr.url, state: 'merged', capturedAt: new Date().toISOString(), truncated: false,
  };
  for (const [label, content] of [['手动摘录', supplied.content], ['访客摘录', guest.content],
    ['公开快照', workMaterial(pr, '片段', { ...record, truncated: true }).content]]) {
    const file = await useAttachment(label, content);
    const result = await review(file.taskId);
    expect(result.sources[0]).toMatchObject({ state: 'partial', service: '附件', scope: label });
    expect(result.rows[0]).toMatchObject({ match: pending, quotes: [{ text: quote }] });
  }
  const snapshot = await useAttachment('完整描述', workMaterial(pr, '标题', record).content);
  const result = await review(snapshot.taskId);
  expect(result.sources[0]).toMatchObject({ scope: '公开快照', state: 'exact', service: '附件' });
  expect(result.rows[0].match).toEqual(matched);
});

it('matches frozen local versions, retaining same-title conflicts and blocking deleted or rewritten materials', async () => {
  const a = app.workspace.addLibrary(botId, { title: '纪要', content: old, requestId: 'a' });
  const b = app.workspace.addLibrary(botId, { title: '纪要', content: quote, requestId: 'b' });
  const task = await deliver('library');
  app.library.update(botId, b.id, 1, { title: '新稿', content: '新内容。' });
  const result = await review(task);
  expect(result.sources.map(s => s.revision)).toEqual([1, 1]);
  expect(result.sources[0].title).not.toBe(result.sources[1].title);
  expect(result.rows[0]).toMatchObject({
    conflict: true, match: { text: true, owner: true, due: false }, quotes: [{ text: old }, { text: quote }],
  });
  app.store.remove('bot-library', a.id);
  app.store.remove('bot-library-rev', b.id + ':1');
  const missing = await review(task);
  expect(missing.sources.map(s => s.state)).toEqual(['unavailable', 'unavailable']);
  expect(missing.rows[0]).toMatchObject({ match: pending, quotes: [] });
});

it('checks the published edition, not its chat introduction, and keeps feedback apart from exports', async () => {
  await installFeishu();
  const instruction = '写一份会议纪要';
  model.appendResponses([
    tool('feishu_read_doc', { page: feishu.resource }),
    tool('publish_page', { instruction, title: '例会纪要', content: action }),
    fauxAssistantMessage('本次纪要已整理。'),
  ]);
  const task = app.tasks.send(botId, instruction, 'published', { appSource: feishu });
  await app.waitForTask(task.taskId);
  const result = app.deliverables.forTask(task.taskId)!;
  expect(result.page?.content).toBe(action);
  const path = '/api/pages/' + encodeURIComponent(result.id);
  const edition = await server.inject(path);
  expect(edition.statusCode).toBe(200);
  expect(edition.json().meetingEvidence).toBe(true);
  expect(edition.body).not.toContain(quote);
  const confirmed = await review(task.taskId);
  expect(confirmed.rows[0]).toMatchObject({ match: matched, quotes: [{ text: quote }] });
  const url = '/api/tasks/' + task.taskId + '/meeting-feedback';
  const reason = '已和小禾核对，仍需补充交付时点。';
  const save = (requestId: string, decision: string, reason?: string) =>
    server.inject({ method: 'POST', url, payload: { requestId, decision, reason } });
  expect((await save('1', 'edit')).statusCode).toBe(400);
  const saved = await save('1', 'edit', reason);
  expect(saved.statusCode).toBe(200);
  expect((await save('1', 'edit', reason)).json()).toEqual(saved.json());
  const updated = await save('2', 'usable');
  expect(updated.statusCode).toBe(200);
  expect(updated.body).not.toContain(reason);
  const checked = await review(task.taskId);
  expect(checked.feedback).toMatchObject([{ decision: 'edit', reason }, { decision: 'usable' }]);
  for (const target of [path, path + '/download', path + '/download?format=html', '/api/bots/' + botId + '/chat']) {
    const read = await server.inject(target);
    expect(read.body).not.toContain(reason);
    expect(read.body).not.toContain(quote);
  }
  await app.connectors.setGrant(botId, 'feishu', []);
  expect((await save('3', 'usable')).statusCode).toBe(409);
});

it('will not use an earlier read from another assistant or a disconnected original owner', async () => {
  await installFeishu();
  const main = botId;
  botId = app.bots.create({ name: '评审助手', purpose: '评审', }, 'other-bot').bot.botId;
  await app.connectors.setGrant(botId, 'feishu', [other.resource]);
  const away = await deliver('away', other);
  botId = main;
  const here = await deliver('here', feishu);
  const count = fake.requests.length;
  expect((await inspect(here, away)).statusCode).toBe(409);
  expect(fake.requests).toHaveLength(count);
  app.tasks.patch(here, { botSnapshot: { ...app.tasks.get(here).botSnapshot, ownerId: 'other-owner' } });
  expect((await inspect(here)).statusCode).toBe(403);
  expect(fake.requests).toHaveLength(count);
});

it('delivers machine-checkable fields following the meeting format the assistant actually receives', async () => {
  app.workspace.addLibrary(botId, { title: '本周会议', content: quote, requestId: 'format-doc' });
  model.appendResponses([context => {
    const system = JSON.stringify(context.messages.filter(message => message.role === 'system'));
    const format = system.match(/行动项：[^｜]+｜负责人：[^｜]+｜期限：[^。]+/u)?.[0];
    return fauxAssistantMessage(format ? action : '清单交给小禾，周四到期。');
  }]);
  const task = app.tasks.send(botId, '请整理会议纪要', 'format');
  await app.waitForTask(task.taskId);
  const result = await review(task.taskId);
  expect(result.rows[0]).toMatchObject({ match: matched, quotes: [{ text: quote }] });
});

it('invalidates open evidence once on loss of access without publishing resource or account data', async () => {
  await installFeishu();
  const original = app.store.latestEventSeq();
  await app.connectors.setGrant(botId, 'feishu', [other.resource]);
  await app.connectors.setGrant(botId, 'feishu', [other.resource]);
  const changes = () => app.store.eventsAfter(original).filter(event => event.type === 'document-access.revoked');
  expect(changes().map(event => event.data)).toEqual([{}]);
  expect(changes()[0].botId).toBe(botId);
  await installFeishu('larksuite.com');
  expect(changes()).toHaveLength(2);
  await app.connectors.uninstall('feishu');
  expect(changes()).toHaveLength(3);
  expect(JSON.stringify(changes())).not.toMatch(/page:|doxcn|周报|principalKey|token|secret/iu);
});

it('makes a task with multiple reads of different versions unavailable instead of choosing the last', async () => {
  await installFeishu();
  model.appendResponses([tool('feishu_read_doc', { page: feishu.resource }), () => {
    revision = 17;
    return tool('feishu_read_doc', { page: feishu.resource });
  }]);
  const task = await deliver('drift', feishu, action, false);
  const count = fake.requests.length;
  const result = await review(task);
  expect(result.sources[0].state).toBe('unavailable');
  expect(result.rows[0]).toMatchObject({ match: pending, quotes: [] });
  expect(fake.requests).toHaveLength(count);
});

it('checks both grants after reading the comparison even when the first document already returned', async () => {
  await installFeishu();
  const prior = await deliver('prior', other);
  const task = await deliver('latest', feishu);
  let reads = 0;
  afterDoc = async () => {
    if (++reads === 2) await app.connectors.setGrant(botId, 'feishu', [other.resource]);
  };
  const response = await inspect(task, prior);
  expect(reads).toBe(2);
  expect(response.statusCode).toBe(409);
  expect(response.body).not.toContain(quote);
  expect(response.body).not.toContain(old);
});

it('does not disclose manually entered feedback from a revoked document that lacked a read', async () => {
  await installFeishu();
  const task = await deliver('no-read', feishu, action, false);
  const url = '/api/tasks/' + task + '/meeting-feedback';
  const payload = { requestId: 'saved', decision: 'pending', reason: '私人修改记录' };
  expect((await server.inject({ method: 'POST', url, payload })).statusCode).toBe(200);
  await app.connectors.setGrant(botId, 'feishu', []);
  const response = await inspect(task);
  expect(response.statusCode).toBe(409);
  expect(response.body).not.toContain(payload.reason);
});

it('drops comparison titles that lose access while the main source is still in flight', async () => {
  await installFeishu();
  await deliver('prior', other);
  const task = await deliver('main', feishu);
  afterDoc = async () => { await app.connectors.setGrant(botId, 'feishu', [feishu.resource]); };
  const result = await review(task);
  expect(result.rows[0].match).toEqual(matched);
  expect(result.choices).toEqual([]);
});

it.each([1770032, 99991663])('blocks a provider-side revocation (%i), including the private review log', async error => {
  await installFeishu();
  const task = await deliver('main', feishu);
  const url = '/api/tasks/' + task + '/meeting-feedback';
  const payload = { requestId: 'saved', decision: 'pending', reason: '私人修改记录' };
  expect((await server.inject({ method: 'POST', url, payload })).statusCode).toBe(200);
  remoteError = error;
  const result = await inspect(task);
  expect([403, 409]).toContain(result.statusCode);
  expect(result.body).not.toMatch(/无关敏感段落|私人修改记录|小禾/u);
  if (error === 99991663) {
    const before = fake.requests.length;
    expect((await inspect(task)).statusCode).toBe(409);
    expect(fake.requests).toHaveLength(before);
  }
});

it('does not record ordinary document reads as meeting material or surface unrelated owner lookups', async () => {
  await installFeishu();
  model.appendResponses([tool('feishu_read_doc', { page: feishu.resource }), fauxAssistantMessage('负责人是小禾。')]);
  const task = app.tasks.send(botId, '部门负责人是谁', 'other', { appSource: feishu });
  await app.waitForTask(task.taskId);
  expect(app.store.list('meeting-read')).toEqual([]);
  expect((await inspect(task.taskId)).statusCode).toBe(404);
});

it('keeps local fields pending when the carried text ended before the quoted sentence', async () => {
  app.workspace.addLibrary(botId, { title: '例会', content: '长文。'.repeat(800) + quote, requestId: 'long' });
  const task = await deliver('library-truncated');
  const result = await review(task);
  expect(result.sources[0].state).toBe('partial');
  expect(result.rows[0].match).toEqual(pending);
});
