import { afterEach, expect, test } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import { ATTACHMENT_TTL_MS } from '../src/bots/library.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AttachmentChips } from '../web/src/AttachmentChips';

const FIXTURES = new URL('./fixtures/', import.meta.url);
const CHECK = '校验码 GA-7Q3-群附件';
let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;
afterEach(async () => {
  await server?.close();
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function open() {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-group-attach-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  server = await createHttpServer(app);
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'research').bot;
  const host = app.bots.list().find(bot => bot.isMain)!;
  const group = app.groups.create({ memberBotIds: [meeting.botId, research.botId], requestId: 'g' });
  return { meeting, research, host, group };
}

async function upload(url: string, payload: Record<string, string>) {
  return server.inject({ method: 'POST', url, payload });
}

test('群里加的文件只属于这个群：不出现在主助手的单聊里，单聊也用不了它', async () => {
  const { host, group } = await open();
  const added = await upload(`/api/groups/${group.groupId}/attachments`, { requestId: 'a', fileName: '周报.txt', content: CHECK });
  expect(added.statusCode).toBe(201);
  expect(added.json()).toMatchObject({ title: '周报.txt', groupId: group.groupId });
  const listed = (await server.inject(`/api/groups/${group.groupId}/attachments`)).json().attachments;
  expect(listed.map((a: { title: string }) => a.title)).toEqual(['周报.txt']);
  expect((await server.inject(`/api/bots/${host.botId}/attachments`)).json().attachments).toEqual([]);

  const id = added.json().id as string;
  const viaChat = await server.inject({
    method: 'POST', url: `/api/bots/${host.botId}/messages`, payload: { content: '看看', requestId: 'c', attachmentIds: [id] },
  });
  expect(viaChat.statusCode).toBe(400);
  const keep = await server.inject({ method: 'POST', url: `/api/bots/${host.botId}/attachments/${id}/keep`, payload: {} });
  expect(keep.statusCode).toBe(404);
  const discardFromChat = await server.inject({ method: 'DELETE', url: `/api/bots/${host.botId}/attachments/${id}` });
  expect(discardFromChat.statusCode).toBe(404);
  expect((await server.inject(`/api/groups/${group.groupId}/attachments`)).json().attachments).toHaveLength(1);
});

test('单聊里加的文件不能带进群消息，另一个群的文件也不能', async () => {
  const { host, meeting, group } = await open();
  const other = app.groups.create({ memberBotIds: [meeting.botId], requestId: 'g2' });
  const single = await upload(`/api/bots/${host.botId}/attachments`, { requestId: 's', fileName: '单聊.txt', content: '单聊' });
  const elsewhere = await upload(`/api/groups/${other.groupId}/attachments`, { requestId: 'o', fileName: '别群.txt', content: '别群' });
  for (const [requestId, id] of [['m-1', single.json().id], ['m-2', elsewhere.json().id]]) {
    const sent = await server.inject({
      method: 'POST', url: `/api/groups/${group.groupId}/messages`, payload: { content: '看看', requestId, attachmentIds: [id] },
    });
    expect(sent.statusCode).toBe(400);
    expect(sent.json().error).toContain('附件不存在或已使用');
  }
  expect((await server.inject(`/api/bots/${host.botId}/attachments`)).json().attachments).toHaveLength(1);
  expect((await server.inject(`/api/groups/${other.groupId}/attachments`)).json().attachments).toHaveLength(1);
});

test('带文件发群消息：主持与被 @ 的成员读到同一份冻结快照，文件随这条消息用掉', async () => {
  const { meeting, research, group } = await open();
  const text = await upload(`/api/groups/${group.groupId}/attachments`, { requestId: 'a', fileName: '周报.txt', content: CHECK });
  const pdfBytes = await readFile(new URL('sample.pdf', FIXTURES));
  const pdf = await upload(`/api/groups/${group.groupId}/attachments`, {
    requestId: 'b', fileName: '资料.pdf', bytes: pdfBytes.toString('base64'),
  });
  expect(pdf.statusCode).toBe(201);
  const attachmentIds = [text.json().id, pdf.json().id];
  const payload = { content: '按附件整理', requestId: 'm', mentions: [meeting.botId, research.botId], attachmentIds };
  const sent = await server.inject({ method: 'POST', url: `/api/groups/${group.groupId}/messages`, payload });
  expect(sent.statusCode).toBe(202);
  // The same request again is the same message, not a second one that finds its files already used.
  const again = await server.inject({ method: 'POST', url: `/api/groups/${group.groupId}/messages`, payload });
  expect(again.json().taskId).toBe(sent.json().taskId);
  await app.waitForTask(sent.json().taskId, 15_000);

  expect((await server.inject(`/api/groups/${group.groupId}/attachments`)).json().attachments).toEqual([]);
  const parent = app.tasks.get(sent.json().taskId);
  const attached = (task: TaskRecord) => (task.libraryContext ?? []).filter(entry => entry.attachment);
  expect(attached(parent).map(entry => entry.title)).toEqual(['周报.txt', '资料.pdf']);
  expect(attached(parent)[0]?.content).toBe(CHECK);
  const members = app.tasks.children(parent.taskId);
  expect(members.map(task => task.botId)).toEqual([meeting.botId, research.botId]);
  for (const member of members) {
    expect(attached(member)).toEqual(attached(parent));
    expect(member.librarySnapshot).toEqual(parent.librarySnapshot);
  }
  const chat = (await server.inject(`/api/groups/${group.groupId}/chat`)).json();
  expect(attached(chat.tasks[0]).map((entry: { title: string }) => entry.title)).toEqual(['周报.txt', '资料.pdf']);
});

test('没发出去的群附件过一天在宿主启动时清掉，与单聊相同', async () => {
  const { group } = await open();
  await upload(`/api/groups/${group.groupId}/attachments`, { requestId: 'a', fileName: '旧.md', content: '旧' });
  app.library.sweepAttachments(Date.now() + ATTACHMENT_TTL_MS + 1);
  expect((await server.inject(`/api/groups/${group.groupId}/attachments`)).json().attachments).toEqual([]);
});

test('群附件可以在发送前移除；群归档后不能再加文件', async () => {
  const { group } = await open();
  const added = await upload(`/api/groups/${group.groupId}/attachments`, { requestId: 'a', fileName: '草稿.md', content: '草稿' });
  const removed = await server.inject({ method: 'DELETE', url: `/api/groups/${group.groupId}/attachments/${added.json().id}` });
  expect(removed.statusCode).toBe(200);
  expect((await server.inject(`/api/groups/${group.groupId}/attachments`)).json().attachments).toEqual([]);
  app.groups.archive(group.groupId);
  const late = await upload(`/api/groups/${group.groupId}/attachments`, { requestId: 'b', fileName: '晚了.md', content: '晚了' });
  expect(late.statusCode).toBe(409);
});

test('群里的附件芯片只有“移除”，不提供“保存为资料”', () => {
  const chip = { id: 'f', botId: 'host', groupId: 'g', title: '周报.txt', content: CHECK, fileName: '周报.txt', createdAt: '' };
  const html = renderToStaticMarkup(createElement(AttachmentChips, { attachments: [chip], busy: false, onDiscard: () => undefined }));
  expect(html).toContain('周报.txt');
  expect(html).toContain('移除');
  expect(html).not.toContain('保存为资料');
});

test('主持提议“交给某某”，确认后发出的群消息仍带着原消息的附件', async () => {
  const { research, group } = await open();
  const file = await upload(`/api/groups/${group.groupId}/attachments`, { requestId: 'a', fileName: '周报.txt', content: CHECK });
  const named = await server.inject({
    method: 'POST', url: `/api/groups/${group.groupId}/messages`,
    payload: { content: '让研究助手检查附件里的风险', requestId: 'm-1', attachmentIds: [file.json().id] },
  });
  await app.waitForTask(named.json().taskId, 15_000);
  const host = app.bots.list().find(bot => bot.isMain)!;
  const [card] = app.proposals.listForBot(host.botId).filter(p => p.taskId === named.json().taskId);
  expect(card).toBeDefined();
  const posted = app.tasks.get(app.proposals.confirm(card.proposalId, 'confirm-1').result!.taskId!);
  await app.waitForTask(posted.taskId, 15_000);
  const attached = (task: TaskRecord) => (task.libraryContext ?? []).filter(note => note.attachment).map(note => note.content);
  expect(attached(posted)).toEqual([CHECK]);
  const [member] = app.tasks.children(posted.taskId);
  expect(member.botId).toBe(research.botId);
  expect(attached(member)).toEqual([CHECK]);
});

test('原消息撤回后，它的“交给某某？”卡片不能再确认，也不会带着它的文件发出', async () => {
  const { group } = await open();
  const file = await upload(`/api/groups/${group.groupId}/attachments`, { requestId: 'a', fileName: '周报.txt', content: CHECK });
  const named = await server.inject({
    method: 'POST', url: `/api/groups/${group.groupId}/messages`,
    payload: { content: '让研究助手检查附件里的风险', requestId: 'm-1', attachmentIds: [file.json().id] },
  });
  await app.waitForTask(named.json().taskId, 15_000);
  const host = app.bots.list().find(bot => bot.isMain)!;
  const [card] = app.proposals.listForBot(host.botId).filter(p => p.taskId === named.json().taskId);
  const said = app.groups.messages(group.groupId, 20).find(m => m.taskId === named.json().taskId && m.role === 'user')!;
  await server.inject({ method: 'POST', url: `/api/groups/${group.groupId}/messages/${said.id}/recall` });
  const before = app.groups.runs(group.groupId).length;
  expect(() => app.proposals.confirm(card.proposalId, 'confirm-1')).toThrow();
  expect(app.groups.runs(group.groupId).length).toBe(before);
});

test('群消息只带这条消息的附件，不带主持自己资料库里的资料', async () => {
  const { host, meeting, group } = await open();
  app.library.import(host.botId, { requestId: 'n', fileName: '主持的私人笔记.md', content: '只属于主持的内容' });
  const plain = await server.inject({
    method: 'POST', url: `/api/groups/${group.groupId}/messages`,
    payload: { content: '整理一下', requestId: 'm-1', mentions: [meeting.botId] },
  });
  await app.waitForTask(plain.json().taskId, 15_000);
  const first = app.tasks.get(plain.json().taskId);
  expect(first.libraryContext ?? []).toEqual([]);
  expect(first.librarySnapshot ?? []).toEqual([]);
  expect(app.tasks.children(first.taskId)[0]?.libraryContext ?? []).toEqual([]);

  const file = await upload(`/api/groups/${group.groupId}/attachments`, { requestId: 'a', fileName: '周报.txt', content: CHECK });
  const withFile = await server.inject({
    method: 'POST', url: `/api/groups/${group.groupId}/messages`,
    payload: { content: '按附件整理', requestId: 'm-2', mentions: [meeting.botId], attachmentIds: [file.json().id] },
  });
  await app.waitForTask(withFile.json().taskId, 15_000);
  const second = app.tasks.get(withFile.json().taskId);
  expect((second.libraryContext ?? []).map(note => note.title)).toEqual(['周报.txt']);
  expect((second.librarySnapshot ?? []).map(note => note.title)).toEqual(['周报.txt']);
  expect((app.tasks.children(second.taskId)[0]?.libraryContext ?? []).map(note => note.title)).toEqual(['周报.txt']);
});
