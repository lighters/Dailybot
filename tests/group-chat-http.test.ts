import { afterEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';

let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;
afterEach(async () => {
  await server?.close();
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function open() {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-group-http-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  server = await createHttpServer(app);
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'research').bot;
  return { meeting, research, host: app.bots.list().find(bot => bot.isMain)! };
}

test('建群、@ 两位发消息、读群对话：群里的事不出现在主助手的单聊里', async () => {
  const { meeting, research, host } = await open();
  const created = await server.inject({
    method: 'POST', url: '/api/groups', payload: { requestId: 'g', memberBotIds: [meeting.botId, research.botId] },
  });
  expect(created.statusCode).toBe(201);
  const group = created.json();
  const listed = (await server.inject('/api/groups')).json().groups;
  expect(listed.map((item: { group: { groupId: string } }) => item.group.groupId)).toEqual([group.groupId]);
  expect(listed[0].host.isMain).toBe(true);
  const sent = await server.inject({
    method: 'POST', url: `/api/groups/${group.groupId}/messages`,
    payload: { content: '整理并核对', requestId: 'm-1', mentions: [meeting.botId, research.botId] },
  });
  expect(sent.statusCode).toBe(202);
  const busy = await server.inject({
    method: 'POST', url: `/api/groups/${group.groupId}/messages`, payload: { content: '第二条', requestId: 'm-2' },
  });
  expect(busy.statusCode).toBe(409);
  await app.waitForTask(sent.json().taskId, 15_000);
  const chat = (await server.inject(`/api/groups/${group.groupId}/chat`)).json();
  expect(chat.messages.filter((m: { role: string }) => m.role !== 'system')).toHaveLength(4);
  expect(chat.tasks).toHaveLength(1);
  expect(chat.tasks[0].groupTranscript).toBeUndefined();
  // The frozen record is never handed out again, so a message recalled later cannot come back through it.
  expect((await server.inject(`/api/tasks/${chat.tasks[0].taskId}`)).json().groupTranscript).toBeUndefined();
  expect(chat.delegatedTasks.map((t: { botId: string }) => t.botId)).toEqual([meeting.botId, research.botId]);
  expect(chat.members.map((bot: { name: string }) => bot.name)).toEqual(['会议助手', '研究助手']);
  const runs = (await server.inject(`/api/groups/${group.groupId}/runs`)).json().runs;
  expect(runs).toHaveLength(1);
  const hostChat = (await server.inject(`/api/bots/${host.botId}/chat`)).json();
  expect(hostChat.messages).toEqual([]);
  expect(hostChat.tasks).toEqual([]);
});

test('请求体按 schema 校验：成员数、@ 数与群名长度', async () => {
  const { meeting, research } = await open();
  const bad = [
    { requestId: 'a', memberBotIds: [] },
    { requestId: 'b', memberBotIds: [meeting.botId, research.botId, 'x', 'y'] },
    { requestId: 'c', memberBotIds: [meeting.botId], name: '名'.repeat(41) },
  ];
  for (const payload of bad) expect((await server.inject({ method: 'POST', url: '/api/groups', payload })).statusCode).toBe(400);
  const group = app.groups.create({ memberBotIds: [meeting.botId], requestId: 'g' });
  const tooMany = await server.inject({
    method: 'POST', url: `/api/groups/${group.groupId}/messages`,
    payload: { content: 'x', requestId: 'm', mentions: ['1', '2', '3', '4', '5'] },
  });
  expect(tooMany.statusCode).toBe(400);
  const outsider = await server.inject({
    method: 'POST', url: `/api/groups/${group.groupId}/messages`, payload: { content: 'x', requestId: 'm', mentions: [research.botId] },
  });
  expect(outsider.statusCode).toBe(403);
  const stale = await server.inject({ method: 'PATCH', url: `/api/groups/${group.groupId}`, payload: { expectedRevision: 5, name: '新' } });
  expect(stale.statusCode).toBe(409);
  expect((await server.inject(`/api/groups/nope/chat`)).statusCode).toBe(404);
});

test('撤回群里自己的消息：消息与停止意图一起保存，原文不再返回', async () => {
  const { meeting } = await open();
  await app.close();
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  await server.close();
  server = await createHttpServer(app);
  const group = app.groups.create({ memberBotIds: [meeting.botId], requestId: 'g' });
  const task = app.groups.send(group.groupId, { content: '慢慢做', clientRequestId: 'm-1' });
  const [message] = app.groups.messages(group.groupId, 10).filter(m => m.role === 'user');
  const recalled = await server.inject({ method: 'POST', url: `/api/groups/${group.groupId}/messages/${message.id}/recall` });
  expect(recalled.statusCode).toBe(200);
  expect(recalled.json().message.content).toBe('');
  expect(app.tasks.get(task.taskId)).toMatchObject({ status: 'cancelled', messageRecalledAt: expect.any(String) });
  const chat = (await server.inject(`/api/groups/${group.groupId}/chat`)).json();
  expect(chat.messages.find((m: { id: string }) => m.id === message.id).content).toBe('');
});

test('群里成员等确认的本机命令随群对话返回，能在群里看到并处理', async () => {
  const { meeting } = await open();
  const group = app.groups.create({ memberBotIds: [meeting.botId], requestId: 'g' });
  const parent = app.groups.send(group.groupId, { content: '看一下磁盘', mentions: [meeting.botId], clientRequestId: 'm-1' });
  await app.waitForTask(parent.taskId, 15_000);
  const [member] = app.tasks.children(parent.taskId);
  const now = new Date().toISOString();
  app.computer.commands.insertOnce({
    id: 'cmd-1', taskId: member.taskId, runId: member.taskId, botId: meeting.botId, origin: 'delegation', command: 'df -h',
    cwd: '/', reason: '看磁盘', status: 'pending_approval', output: '', outputTruncated: false, createdAt: now, updatedAt: now,
  });
  const chat = (await server.inject(`/api/groups/${group.groupId}/chat`)).json();
  expect(chat.commands.map((c: { id: string; taskId: string }) => [c.id, c.taskId])).toEqual([['cmd-1', member.taskId]]);
});

test('成员归档后：改别的成员不受影响，@ 它直接说明已归档，不花请求', async () => {
  const { meeting, research } = await open();
  const group = app.groups.create({ memberBotIds: [meeting.botId, research.botId], requestId: 'g' });
  await app.archiveBot(meeting.botId);
  const writer = app.bots.create({ name: '周报助手', purpose: '写周报' }, 'writer').bot;
  const changed = await server.inject({
    method: 'PATCH', url: `/api/groups/${group.groupId}`,
    payload: { expectedRevision: 1, memberBotIds: [meeting.botId, research.botId, writer.botId] },
  });
  expect(changed.statusCode).toBe(200);
  const named = await server.inject({
    method: 'POST', url: `/api/groups/${group.groupId}/messages`,
    payload: { content: '@会议助手 整理纪要', requestId: 'm-1', mentions: [meeting.botId] },
  });
  expect(named.statusCode).toBe(409);
  expect(named.json().error).toContain('会议助手已归档');
  expect(app.groups.runs(group.groupId)).toEqual([]);
  const re = await server.inject({
    method: 'PATCH', url: `/api/groups/${group.groupId}`,
    payload: { expectedRevision: 2, memberBotIds: [research.botId, app.bots.create({ name: 'X', purpose: 'x' }, 'x').bot.botId] },
  });
  expect(re.statusCode).toBe(200);
});

test('查询一条群消息请求是否已送达：只读缓存，没送达的不会因此被发出', async () => {
  const { meeting } = await open();
  const group = app.groups.create({ memberBotIds: [meeting.botId], requestId: 'g' });
  const sent = app.groups.send(group.groupId, { content: '整理', clientRequestId: 'gm-1' });
  const found = await server.inject(`/api/groups/${group.groupId}/messages/requests/gm-1`);
  expect(found.statusCode).toBe(200);
  expect(found.json().taskId).toBe(sent.taskId);
  expect((await server.inject(`/api/groups/${group.groupId}/messages/requests/gm-never`)).statusCode).toBe(404);
  expect(app.groups.runs(group.groupId)).toHaveLength(1);
});
