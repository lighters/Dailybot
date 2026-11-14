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
  dir = await mkdtemp(join(tmpdir(), 'dailybot-group-results-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  server = await createHttpServer(app);
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'research').bot;
  const host = app.bots.list().find(bot => bot.isMain)!;
  const group = app.groups.create({ name: '周会群', memberBotIds: [meeting.botId, research.botId], requestId: 'g' });
  return { meeting, research, host, group };
}

async function say(groupId: string, requestId: string, mentions: string[] = []) {
  const sent = await server.inject({
    method: 'POST', url: `/api/groups/${groupId}/messages`, payload: { content: '整理本周进展', requestId, mentions },
  });
  expect(sent.statusCode).toBe(202);
  return app.waitForTask(sent.json().taskId, 15_000);
}

const save = (taskId: string, saved = true) =>
  server.inject({ method: 'POST', url: `/api/tasks/${taskId}/deliverable`, payload: { saved } });

test('群里成员的回复可以存为成果：记在成员名下，带上群的来源，列在已保存成果里', async () => {
  const { meeting, group } = await open();
  const parent = await say(group.groupId, 'm-1', [meeting.botId]);
  const [member] = app.tasks.children(parent.taskId);
  expect((await server.inject('/api/deliverables?selection=saved')).json().deliverables).toEqual([]);

  const saved = await save(member.taskId);
  expect(saved.statusCode).toBe(200);
  expect(saved.json().deliverable).toMatchObject({ botId: meeting.botId, taskId: member.taskId, groupId: group.groupId, excluded: false });
  const listed = (await server.inject('/api/deliverables?selection=saved')).json().deliverables;
  expect(listed).toHaveLength(1);
  expect(listed[0]).toMatchObject({ botName: '会议助手', groupId: group.groupId, groupName: '周会群' });

  const chat = (await server.inject(`/api/groups/${group.groupId}/chat`)).json();
  expect(chat.deliverables.map((d: { taskId: string }) => d.taskId)).toEqual([member.taskId]);

  const removed = await save(member.taskId, false);
  expect(removed.json().deliverable.excluded).toBe(true);
  expect((await server.inject('/api/deliverables?selection=saved')).json().deliverables).toEqual([]);
});

test('没有 @ 时主持的回答也能存为成果；群里的回复不会自动成为候选', async () => {
  const { host, group } = await open();
  const parent = await say(group.groupId, 'm-1');
  expect((await server.inject('/api/deliverables')).json().deliverables).toEqual([]);
  const saved = await save(parent.taskId);
  expect(saved.statusCode).toBe(200);
  expect(saved.json().deliverable).toMatchObject({ botId: host.botId, groupId: group.groupId });
});

test('群里存下的成果不能在单聊里继续修改', async () => {
  const { meeting, group } = await open();
  const parent = await say(group.groupId, 'm-1', [meeting.botId]);
  const [member] = app.tasks.children(parent.taskId);
  const deliverable = (await save(member.taskId)).json().deliverable;
  const revise = await server.inject({
    method: 'POST', url: `/api/bots/${meeting.botId}/messages`,
    payload: { content: '再改一版', requestId: 'r-1', revisionOf: deliverable.id },
  });
  expect(revise.statusCode).toBe(409);
  expect(revise.json().error).toContain('群聊里的成果');
});

test('撤回群消息后，它的成员回复不再出现在成果里', async () => {
  const { meeting, group } = await open();
  const parent = await say(group.groupId, 'm-1', [meeting.botId]);
  const [member] = app.tasks.children(parent.taskId);
  await save(member.taskId);
  const [message] = app.groups.messages(group.groupId, 10).filter(m => m.role === 'user');
  const recalled = await server.inject({ method: 'POST', url: `/api/groups/${group.groupId}/messages/${message.id}/recall` });
  expect(recalled.statusCode).toBe(200);
  expect((await server.inject('/api/deliverables?selection=saved')).json().deliverables).toEqual([]);
});

test('单聊交办出去的子任务仍不能单独存为成果', async () => {
  const { meeting, host } = await open();
  const parent = app.tasks.send(host.botId, '让「会议助手」负责：整理本周纪要', 'handoff');
  await app.waitForTask(parent.taskId, 15_000);
  const [child] = app.tasks.children(parent.taskId);
  expect(child?.botId).toBe(meeting.botId);
  expect((await save(child.taskId)).statusCode).toBe(409);
});

test('主持不需要收尾时的空标记、Dailybot 写的执行结果行都不能存为成果；群里存下的成果不能存入成员的资料', async () => {
  const { meeting, group } = await open();
  const parent = await say(group.groupId, 'm-1', [meeting.botId]);
  const [member] = app.tasks.children(parent.taskId);
  const quiet = { ...app.tasks.get(parent.taskId), response: '【无需收尾】' };
  expect(() => app.deliverables.setSaved(quiet, true)).toThrow('仅能保存已完成的普通回复为成果');
  const status = { ...app.tasks.get(parent.taskId), response: '群聊执行结果：会议助手：已完成。' };
  expect(() => app.deliverables.setSaved(status, true)).toThrow('仅能保存已完成的普通回复为成果');
  await save(member.taskId);
  const toLibrary = await server.inject({
    method: 'POST', url: `/api/bots/${meeting.botId}/library/from-result`, payload: { taskId: member.taskId },
  });
  expect(toLibrary.statusCode).toBe(409);
  expect(toLibrary.json().error).toContain('群聊里的成果');
});

test('按群名能搜到在这个群里存下的成果', async () => {
  const { meeting, group } = await open();
  const parent = await say(group.groupId, 'm-1', [meeting.botId]);
  await save(app.tasks.children(parent.taskId)[0].taskId);
  const found = (await server.inject(`/api/deliverables?q=${encodeURIComponent('周会')}`)).json().deliverables;
  expect(found.map((d: { groupName?: string }) => d.groupName)).toEqual(['周会群']);
  expect((await server.inject(`/api/deliverables?q=${encodeURIComponent('不存在的群')}`)).json().deliverables).toEqual([]);
});
