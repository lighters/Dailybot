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

const ASK = { title: '整理前需要确认', questions: [{ id: 'week', prompt: '整理哪一周？', kind: 'choice' as const, options: ['本周', '上周'] }] };

async function open() {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-pending-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  server = await createHttpServer(app);
  const host = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'research').bot;
  return { host, meeting, research };
}

const pending = async () => (await server.inject('/api/pending')).json().items as {
  kind: string; id: string; botId: string; taskId: string; groupId?: string; label: string; summary: string;
}[];

test('待处理列出所有助手里等你决定的确认卡和提问卡，处理后就不再列出', async () => {
  const { host, meeting, research } = await open();
  expect(await pending()).toEqual([]);

  const request = app.tasks.send(host.botId, '让会议助手整理纪要', 'r-1');
  const card = app.proposals.create({
    runId: request.runId, taskId: request.taskId, botId: host.botId, tool: 'delegate_to_bot',
    args: { delegations: [{ botId: meeting.botId, objective: '整理纪要' }] },
    instruction: '让会议助手整理纪要', summary: '交给「会议助手」：整理纪要',
  });
  const asking = app.tasks.send(research.botId, '核对风险', 'r-2');
  app.tasks.finish(asking.taskId, 'succeeded', '先回答卡片。');
  const asked = app.questions.ask(asking.taskId, ASK);
  expect(asked).toMatchObject({ asked: true });

  const items = await pending();
  expect(items.map(item => [item.kind, item.botId, item.label, item.summary])).toEqual([
    ['proposal', host.botId, '交办', '交给「会议助手」：整理纪要'],
    ['question', research.botId, '提问', '整理前需要确认'],
  ]);
  expect(items[0]).toMatchObject({ id: card.proposalId, taskId: request.taskId });

  app.proposals.dismiss(card.proposalId);
  if ('questionId' in asked) app.questions.dismiss(asked.questionId, 1);
  expect(await pending()).toEqual([]);
});

test('群里主持的确认卡带上群，点开回到群里', async () => {
  const { meeting } = await open();
  const group = app.groups.create({ name: '周会群', memberBotIds: [meeting.botId], requestId: 'g' });
  const message = app.groups.send(group.groupId, { content: '让会议助手整理纪要', clientRequestId: 'm-1' });
  const host = app.bots.list().find(bot => bot.isMain)!;
  app.proposals.create({
    runId: message.runId, taskId: message.taskId, botId: host.botId, tool: 'delegate_to_bot',
    args: { delegations: [{ botId: meeting.botId, objective: '整理纪要' }] },
    instruction: '让会议助手整理纪要', summary: '交给「会议助手」：整理纪要',
  });
  const [item] = await pending();
  expect(item).toMatchObject({ kind: 'proposal', groupId: group.groupId });
});

// Review 2026-10-25: a host's question card in a group is answered in the group, not in the host's own chat.
test('群里主持的提问卡带上群，点开回到群里；群归档后不再列出', async () => {
  const { meeting } = await open();
  const group = app.groups.create({ name: '周会群', memberBotIds: [meeting.botId], requestId: 'g' });
  const message = app.groups.send(group.groupId, { content: '整理纪要', clientRequestId: 'm-1' });
  app.tasks.finish(message.taskId, 'succeeded', '先回答卡片。');
  expect(app.questions.ask(message.taskId, ASK)).toMatchObject({ asked: true });
  expect(await pending()).toMatchObject([{ kind: 'question', groupId: group.groupId, summary: '整理前需要确认' }]);

  app.groups.archive(group.groupId);
  expect(await pending()).toEqual([]);
});

test('本机命令确认列出；群里的命令卡带上群，点开回到群里', async () => {
  const { meeting } = await open();
  const chatTask = app.tasks.send(meeting.botId, '查一下磁盘', 'c-1');
  const group = app.groups.create({ name: '周会群', memberBotIds: [meeting.botId], requestId: 'g' });
  const groupTask = app.groups.send(group.groupId, { content: '整理', clientRequestId: 'm-1' });
  const run = (id: string, taskId: string, createdAt: string) => app.computer.commands.insertOnce({
    id, taskId, runId: taskId, botId: meeting.botId, origin: 'chat', command: 'df -h', cwd: '/', reason: '看磁盘',
    status: 'pending_approval', output: '', outputTruncated: false, createdAt, updatedAt: createdAt,
  });
  run('cmd-chat', chatTask.taskId, '2026-10-24T01:00:00.000Z');
  run('cmd-group', groupTask.taskId, '2026-10-24T01:00:01.000Z');
  const items = await pending();
  expect(items.map(item => [item.kind, item.id, item.label, item.groupId])).toEqual([
    ['command', 'cmd-chat', '本机命令', undefined],
    ['command', 'cmd-group', '本机命令', group.groupId],
  ]);
});

test('归档的助手和群里的卡片不列出（它们已离开左栏），恢复助手后卡片回来', async () => {
  const { host, meeting, research } = await open();
  const own = app.tasks.send(research.botId, '记住周会在周三', 'a-1');
  app.proposals.create({
    runId: own.runId, taskId: own.taskId, botId: research.botId, tool: 'remember', args: { content: '周会在周三' },
    instruction: '记住周会在周三', summary: '记住：周会在周三',
  });
  const group = app.groups.create({ name: '周会群', memberBotIds: [meeting.botId], requestId: 'g' });
  const message = app.groups.send(group.groupId, { content: '让会议助手整理纪要', clientRequestId: 'm-1' });
  app.proposals.create({
    runId: message.runId, taskId: message.taskId, botId: host.botId, tool: 'delegate_to_bot',
    args: { delegations: [{ botId: meeting.botId, objective: '整理纪要' }] },
    instruction: '让会议助手整理纪要', summary: '交给「会议助手」：整理纪要',
  });
  const summaries = async () => (await pending()).map(item => item.summary).sort();
  expect(await summaries()).toEqual(['交给「会议助手」：整理纪要', '记住：周会在周三'].sort());

  await app.archiveBot(research.botId);
  app.tasks.finish(message.taskId, 'succeeded', '需要你确认交给会议助手。');
  app.groups.archive(group.groupId);
  expect(await pending()).toEqual([]);

  app.bots.restore(research.botId);
  expect(await summaries()).toEqual(['记住：周会在周三']);
});

// Review 2026-10-24: a member's card in a group is decided in the group, which is still in the rail.
test('群里一位成员归档后，它在群里等你决定的卡片仍然列出', async () => {
  const { meeting } = await open();
  const group = app.groups.create({ name: '周会群', memberBotIds: [meeting.botId], requestId: 'g' });
  const groupTask = app.groups.send(group.groupId, { content: '整理', clientRequestId: 'm-1' });
  app.computer.commands.insertOnce({
    id: 'cmd-member', taskId: groupTask.taskId, runId: groupTask.taskId, botId: meeting.botId, origin: 'chat',
    command: 'df -h', cwd: '/', reason: '看磁盘', status: 'pending_approval', output: '', outputTruncated: false,
    createdAt: '2026-10-24T01:00:00.000Z', updatedAt: '2026-10-24T01:00:00.000Z',
  });
  await app.archiveBot(meeting.botId);
  expect((await pending()).map(item => [item.id, item.groupId])).toEqual([['cmd-member', group.groupId]]);
});

// Review 2026-10-25 (#69): a hand-off's command card is decided where the user gave the work, the main assistant's chat.
test('交办子任务的本机命令归在主助手的聊天，点开回到交办它的那条回复', async () => {
  const { host, meeting } = await open();
  const request = app.tasks.send(host.botId, '让会议助手整理纪要', 'r-handoff');
  const child = app.handoffs.admit(request.taskId, { botId: meeting.botId, objective: '整理纪要' });
  app.computer.commands.insertOnce({
    id: 'cmd-child', taskId: child.taskId, runId: child.taskId, botId: meeting.botId, origin: 'delegation',
    command: 'df -h', cwd: '/', reason: '看磁盘', status: 'pending_approval', output: '', outputTruncated: false,
    createdAt: '2026-10-25T01:00:00.000Z', updatedAt: '2026-10-25T01:00:00.000Z',
  });
  expect((await pending()).map(item => [item.id, item.botId, item.taskId])).toEqual([['cmd-child', host.botId, request.taskId]]);
});

// 2026-10-27: a member's command card in a group is shown under the message that started the host's task, so the
// row points there; opening it scrolls to that message even before anyone has replied.
test('群里成员的本机命令指向交办它的那条主持任务', async () => {
  const { meeting } = await open();
  const group = app.groups.create({ name: '周会群', memberBotIds: [meeting.botId], requestId: 'g' });
  const hostTask = app.groups.send(group.groupId, {
    content: '@会议助手 整理纪要', mentions: [meeting.botId], clientRequestId: 'm-1',
  });
  const child = app.handoffs.admit(hostTask.taskId, { botId: meeting.botId, objective: '整理纪要' });
  app.computer.commands.insertOnce({
    id: 'cmd-member', taskId: child.taskId, runId: child.taskId, botId: meeting.botId, origin: 'delegation',
    command: 'df -h', cwd: '/', reason: '看磁盘', status: 'pending_approval', output: '', outputTruncated: false,
    createdAt: '2026-10-27T01:00:00.000Z', updatedAt: '2026-10-27T01:00:00.000Z',
  });
  expect((await pending()).map(item => [item.id, item.taskId, item.groupId])).toEqual([
    ['cmd-member', hostTask.taskId, group.groupId],
  ]);
});

// Review 2026-10-27 (H1): a Mac asleep past a card's deadline wakes with the row still pending_approval; the deadline,
// not the timer, decides that it no longer waits.
test('过了截止时间的命令卡不再列在待处理里', async () => {
  const { meeting } = await open();
  const task = app.tasks.send(meeting.botId, '看磁盘', 'r-expired');
  const row = (id: string, expiresAt: string) => app.computer.commands.insertOnce({
    id, taskId: task.taskId, runId: task.taskId, botId: meeting.botId, origin: 'routine', command: 'df -h', cwd: '/',
    reason: '看磁盘', status: 'pending_approval', expiresAt, output: '', outputTruncated: false,
    createdAt: '2026-10-24T01:00:00.000Z', updatedAt: '2026-10-24T01:00:00.000Z',
  });
  row('cmd-past', new Date(Date.now() - 1_000).toISOString());
  row('cmd-future', new Date(Date.now() + 60_000).toISOString());
  expect((await pending()).map(item => item.id)).toEqual(['cmd-future']);
  expect(app.computer.status().pending).toBe(1);
});
