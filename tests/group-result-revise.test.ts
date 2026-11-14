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
  dir = await mkdtemp(join(tmpdir(), 'dailybot-group-revise-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  server = await createHttpServer(app);
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'research').bot;
  const group = app.groups.create({ name: '周会群', memberBotIds: [meeting.botId, research.botId], requestId: 'g' });
  return { meeting, research, group };
}

async function say(groupId: string, requestId: string, mentions: string[], revisionOf?: string) {
  return server.inject({
    method: 'POST', url: `/api/groups/${groupId}/messages`,
    payload: { content: '按我的意见改一版', requestId, mentions, ...(revisionOf ? { revisionOf } : {}) },
  });
}

async function savedResult(groupId: string, botId: string) {
  const sent = await say(groupId, 'm-1', [botId]);
  const parent = await app.waitForTask(sent.json().taskId, 15_000);
  const [member] = app.tasks.children(parent.taskId);
  const saved = await server.inject({ method: 'POST', url: `/api/tasks/${member.taskId}/deliverable`, payload: { saved: true } });
  return { member, deliverable: saved.json().deliverable };
}

test('在群里继续修改成员的成果：@ 原作者，成员读到上一版，存下是同一条成果的第 2 版', async () => {
  const { meeting, group } = await open();
  const first = await savedResult(group.groupId, meeting.botId);
  const sent = await say(group.groupId, 'm-2', [meeting.botId], first.deliverable.id);
  expect(sent.statusCode).toBe(202);
  const parent = await app.waitForTask(sent.json().taskId, 15_000);
  const [child] = app.tasks.children(parent.taskId);
  expect(child).toMatchObject({ botId: meeting.botId, revisionOf: first.deliverable.id });
  expect(child.sourceContext).toMatchObject({ taskId: first.member.taskId, response: first.member.response });
  const second = (await server.inject({
    method: 'POST', url: `/api/tasks/${child.taskId}/deliverable`, payload: { saved: true },
  })).json().deliverable;
  expect(second).toMatchObject({
    version: 2, rootId: first.deliverable.rootId, previousId: first.deliverable.id, groupId: group.groupId, botId: meeting.botId,
  });
  const again = await say(group.groupId, 'm-2', [meeting.botId], first.deliverable.id);
  expect(again.json().taskId).toBe(sent.json().taskId);
});

test('继续修改必须 @ 这份成果的作者；别的群的成果不能拿来改', async () => {
  const { meeting, research, group } = await open();
  const first = await savedResult(group.groupId, meeting.botId);
  const wrong = await say(group.groupId, 'm-2', [research.botId], first.deliverable.id);
  expect(wrong.statusCode).toBe(409);
  expect(wrong.json().error).toContain('@');
  const other = app.groups.create({ name: '别的群', memberBotIds: [meeting.botId], requestId: 'g2' });
  const elsewhere = await say(other.groupId, 'm-3', [meeting.botId], first.deliverable.id);
  expect(elsewhere.statusCode).toBe(404);
});

test('主持的回答存为成果后不能用继续修改：主持从不被 @', async () => {
  const { group } = await open();
  const sent = await say(group.groupId, 'm-1', []);
  const parent = await app.waitForTask(sent.json().taskId, 15_000);
  const saved = (await server.inject({
    method: 'POST', url: `/api/tasks/${parent.taskId}/deliverable`, payload: { saved: true },
  })).json();
  const host = app.bots.list().find(bot => bot.isMain)!;
  const rework = await say(group.groupId, 'm-2', [host.botId], saved.deliverable.id);
  expect(rework.statusCode).toBe(409);
  expect(rework.json().error).toContain('主持');
});

test('已准入的继续修改在原消息撤回后重放，仍返回同一条消息；没保存的回复不能继续修改', async () => {
  const { meeting, group } = await open();
  const first = await savedResult(group.groupId, meeting.botId);
  const sent = await say(group.groupId, 'm-2', [meeting.botId], first.deliverable.id);
  await app.waitForTask(sent.json().taskId, 15_000);
  const original = app.groups.messages(group.groupId, 50)
    .find(m => m.taskId === first.member.parentTaskId && m.role === 'user')!;
  const recalled = await server.inject({ method: 'POST', url: `/api/groups/${group.groupId}/messages/${original.id}/recall` });
  expect(recalled.statusCode).toBe(200);
  const replay = await say(group.groupId, 'm-2', [meeting.botId], first.deliverable.id);
  expect(replay.json().taskId).toBe(sent.json().taskId);

  const fresh = await say(group.groupId, 'm-3', [meeting.botId]);
  const parent = await app.waitForTask(fresh.json().taskId, 15_000);
  const [unsaved] = app.tasks.children(parent.taskId);
  await server.inject({ method: 'POST', url: `/api/tasks/${unsaved.taskId}/deliverable`, payload: { saved: false } });
  const removed = app.deliverables.forTask(unsaved.taskId)!;
  const refused = await say(group.groupId, 'm-4', [meeting.botId], removed.id);
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error).toContain('保存为成果');
});
