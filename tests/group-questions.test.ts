import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type FauxProviderHandle,
} from '@earendil-works/pi-ai/providers/faux';
import type { FastifyInstance } from 'fastify';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import type { UserQuestion } from '../src/contracts/questions.js';

const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const ASK = { title: '整理前需要确认', questions: [{ id: 'week', prompt: '整理哪一周？', kind: 'choice', options: ['本周', '上周'] }] };

let dir: string;
let app: Application | undefined;
let server: FastifyInstance | undefined;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'dailybot-group-questions-')); });
afterEach(async () => {
  await server?.close();
  await app?.close();
  app = undefined;
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-gq',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

async function open(handle: FauxProviderHandle) {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  server = await createHttpServer(app);
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'meeting').bot;
  const host = app.bots.list().find(bot => bot.isMain)!;
  const group = app.groups.create({ name: '周会群', memberBotIds: [meeting.botId], requestId: 'g' });
  return { application: app, http: server, host, group };
}

test('群里主持可以发提问卡：卡片只在群里，回答后在群里按原请求继续', async () => {
  const handle = fake();
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('ask_user', ASK, { id: 'a1' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('请先回答卡片。')),
    fauxAssistantMessage(fauxText('本周进展：发布排期已定。')),
  ]);
  const { application, http, host, group } = await open(handle);
  const file = await application.library.attach(host.botId, { requestId: 'f', fileName: '周报.txt', content: '校验码 GQ-1' }, group.groupId);
  const asked = application.groups.send(group.groupId, { content: '整理进展', clientRequestId: 'm-1', attachmentIds: [file.id] });
  await application.waitForTask(asked.taskId, WAIT_MS);

  const chat = (await http.inject(`/api/groups/${group.groupId}/chat`)).json();
  const [card] = chat.questions as UserQuestion[];
  expect(card).toMatchObject({ taskId: asked.taskId, status: 'pending', title: ASK.title });
  expect((await http.inject(`/api/bots/${host.botId}/chat`)).json().questions).toEqual([]);
  // The round only asked: its line points at the card and is not a result.
  const saved = await http.inject({ method: 'POST', url: `/api/tasks/${asked.taskId}/deliverable`, payload: { saved: true } });
  expect(saved.statusCode).toBe(409);

  const answered = await http.inject({
    method: 'POST', url: `/api/questions/${card.questionId}/answer`,
    payload: { answers: { week: '本周' }, expectedRevision: 1, requestId: 'ans-1' },
  });
  expect(answered.statusCode).toBe(202);
  const followUp = await application.waitForTask((answered.json().task as TaskRecord).taskId, WAIT_MS);
  expect(followUp).toMatchObject({ origin: 'group', groupId: group.groupId, prompt: '整理进展', status: 'succeeded' });
  expect(followUp.userAnswers?.items).toEqual([{ prompt: '整理哪一周？', answer: '本周' }]);
  expect((followUp.libraryContext ?? []).map(note => note.content)).toEqual(['校验码 GQ-1']);

  const after = (await http.inject(`/api/groups/${group.groupId}/chat`)).json();
  const said = after.messages.filter((m: { role: string }) => m.role === 'user').map((m: { content: string }) => m.content);
  expect(said).toEqual(['整理进展', '回答《整理前需要确认》\n整理哪一周：本周']);
  expect(after.questions[0]).toMatchObject({ status: 'answered', answerTaskId: followUp.taskId });
  expect(application.tasks.chat(host.botId)).toEqual([]);
});

test('群归档后回答被拒，不会在归档的群里继续', async () => {
  const handle = fake();
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('ask_user', ASK, { id: 'a1' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('请先回答卡片。')),
  ]);
  const { application, http, group } = await open(handle);
  const asked = application.groups.send(group.groupId, { content: '整理进展', clientRequestId: 'm-1' });
  await application.waitForTask(asked.taskId, WAIT_MS);
  const [card] = (await http.inject(`/api/groups/${group.groupId}/chat`)).json().questions as UserQuestion[];
  application.groups.archive(group.groupId);
  const answered = await http.inject({
    method: 'POST', url: `/api/questions/${card.questionId}/answer`,
    payload: { answers: { week: '本周' }, expectedRevision: 1, requestId: 'ans-1' },
  });
  expect(answered.statusCode).toBe(409);
});

async function askedInGroup(handle: FauxProviderHandle, extra: FauxResponseFactoryLike[] = [], mention = false) {
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('ask_user', ASK, { id: 'a1' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('请先回答卡片。')),
    ...extra,
  ]);
  const opened = await open(handle);
  const mentions = mention ? opened.application.groups.get(opened.group.groupId).memberBotIds : [];
  const asked = opened.application.groups.send(opened.group.groupId, { content: '整理进展', clientRequestId: 'm-1', mentions });
  await opened.application.waitForTask(asked.taskId, WAIT_MS);
  const [card] = (await opened.http.inject(`/api/groups/${opened.group.groupId}/chat`)).json().questions as UserQuestion[];
  return { ...opened, asked, card };
}
type FauxResponseFactoryLike = ReturnType<typeof fauxAssistantMessage>;

async function answer(http: FastifyInstance, card: UserQuestion) {
  return http.inject({
    method: 'POST', url: `/api/questions/${card.questionId}/answer`,
    payload: { answers: { week: '本周' }, expectedRevision: card.revision, requestId: `ans-${card.questionId}` },
  });
}

test('撤回群里的回答消息：卡片失效、回答被清掉，主持单聊仍然是空的', async () => {
  const { application, http, host, group, card } = await askedInGroup(fake(), [fauxAssistantMessage(fauxText('本周进展。'))]);
  const followUp = await application.waitForTask((await answer(http, card)).json().task.taskId, WAIT_MS);
  const said = application.groups.messages(group.groupId, 20).find(m => m.taskId === followUp.taskId && m.role === 'user')!;
  const recalled = await http.inject({ method: 'POST', url: `/api/groups/${group.groupId}/messages/${said.id}/recall` });
  expect(recalled.statusCode).toBe(200);
  const [after] = (await http.inject(`/api/groups/${group.groupId}/chat`)).json().questions as UserQuestion[];
  expect(after.answers).toBeUndefined();
  expect(application.tasks.get(followUp.taskId).messageRecalledAt).toEqual(expect.any(String));
  expect(application.tasks.chat(host.botId)).toEqual([]);
});

test('撤回提问的那条群消息后，卡片失效，回答被拒', async () => {
  const { application, http, group, card, asked } = await askedInGroup(fake());
  const said = application.groups.messages(group.groupId, 20).find(m => m.taskId === asked.taskId && m.role === 'user')!;
  expect((await http.inject({ method: 'POST', url: `/api/groups/${group.groupId}/messages/${said.id}/recall` })).statusCode).toBe(200);
  const [after] = (await http.inject(`/api/groups/${group.groupId}/chat`)).json().questions as UserQuestion[];
  expect(after.status).toBe('expired');
  expect((await answer(http, card)).statusCode).toBe(409);
});

test('群里的卡片可以“暂不回答”；群归档后不能再跳过', async () => {
  const handle = fake();
  const { application, http, group, card } = await askedInGroup(handle, [
    fauxAssistantMessage(fauxToolCall('ask_user', { ...ASK, title: '第二张卡' }, { id: 'a2' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('再请回答一张。')),
  ]);
  const skipped = await http.inject({
    method: 'POST', url: `/api/questions/${card.questionId}/dismiss`, payload: { expectedRevision: card.revision },
  });
  expect(skipped.statusCode).toBe(200);
  expect(skipped.json().status).toBe('dismissed');
  const second = application.groups.send(group.groupId, { content: '再整理一次', clientRequestId: 'm-2' });
  await application.waitForTask(second.taskId, WAIT_MS);
  const pending = ((await http.inject(`/api/groups/${group.groupId}/chat`)).json().questions as UserQuestion[])
    .find(q => q.taskId === second.taskId)!;
  application.groups.archive(group.groupId);
  const late = await http.inject({
    method: 'POST', url: `/api/questions/${pending.questionId}/dismiss`, payload: { expectedRevision: pending.revision },
  });
  expect(late.statusCode).toBe(409);
});

test('点名的成员已移出群时，回答被拒并说明原因，不在群里起新消息', async () => {
  const handle = fake();
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('ask_user', ASK, { id: 'a1' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('请先回答卡片。')),
  ]);
  const { application, http, group } = await open(handle);
  const research = application.bots.create({ name: '研究助手', purpose: '核对' }, 'research').bot;
  const meeting = application.groups.get(group.groupId).memberBotIds[0];
  const grown = application.groups.update(group.groupId, { memberBotIds: [meeting, research.botId], expectedRevision: 1 });
  const asked = application.groups.send(group.groupId, { content: '@研究助手 整理进展', clientRequestId: 'm-1', mentions: [research.botId] });
  await application.waitForTask(asked.taskId, WAIT_MS);
  const card = ((await http.inject(`/api/groups/${group.groupId}/chat`)).json().questions as UserQuestion[])[0];
  expect(card).toBeDefined();
  application.groups.update(group.groupId, { memberBotIds: [meeting], expectedRevision: grown.revision });
  const before = application.groups.messages(group.groupId, 50).length;
  const answered = await answer(http, card);
  expect(answered.statusCode).toBe(409);
  expect(answered.json().error).toContain('已不在群里');
  expect(application.groups.messages(group.groupId, 50).length).toBe(before);
});

test('@ 了成员的群消息里主持先提问：这一轮显示主持的问题，不算交办失败', async () => {
  const { application, card, asked } = await askedInGroup(fake(), [], true);
  expect(asked.groupMentions).toHaveLength(1);
  const settled = application.tasks.get(asked.taskId);
  expect(settled).toMatchObject({ status: 'succeeded', response: '请先回答卡片。' });
  expect(settled.error).toBeUndefined();
  expect(card).toMatchObject({ taskId: asked.taskId, status: 'pending' });
});

test('在群里继续修改成果时主持先提问：回答后作者仍按上一版修改，存下是第 2 版', async () => {
  const handle = fake();
  const { application, http, group } = await open(handle);
  const meeting = application.groups.get(group.groupId).memberBotIds[0];
  const handOff = fauxToolCall('delegate_to_bot', {
    delegations: [{ botId: meeting, objective: '整理进展' }], instruction: '整理进展',
  }, { id: 'd1' });
  handle.appendResponses([
    fauxAssistantMessage(handOff, { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('第一版纪要')),
    fauxAssistantMessage(fauxText('【无需收尾】')),
    fauxAssistantMessage(fauxToolCall('ask_user', ASK, { id: 'a1' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('请先回答卡片。')),
    fauxAssistantMessage(handOff, { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxText('第二版纪要')),
    fauxAssistantMessage(fauxText('【无需收尾】')),
  ]);
  const said = application.groups.send(group.groupId, { content: '整理进展', clientRequestId: 'm-1', mentions: [meeting] });
  await application.waitForTask(said.taskId, WAIT_MS);
  const [first] = application.tasks.children(said.taskId);
  const saved = await http.inject({ method: 'POST', url: `/api/tasks/${first.taskId}/deliverable`, payload: { saved: true } });
  const deliverableId = saved.json().deliverable.id;
  const rework = application.groups.send(group.groupId, {
    content: '整理进展', clientRequestId: 'm-2', mentions: [meeting], revisionOf: deliverableId,
  });
  await application.waitForTask(rework.taskId, WAIT_MS);
  const [card] = ((await http.inject(`/api/groups/${group.groupId}/chat`)).json().questions as UserQuestion[])
    .filter(q => q.taskId === rework.taskId);
  expect(card).toBeDefined();
  const followUp = (await answer(http, card)).json().task as TaskRecord;
  await application.waitForTask(followUp.taskId, WAIT_MS);
  const [second] = application.tasks.children(followUp.taskId);
  expect(second).toMatchObject({ botId: meeting, revisionOf: deliverableId, response: '第二版纪要' });
  expect(second.sourceContext).toMatchObject({ taskId: first.taskId, response: '第一版纪要' });
  const next = await http.inject({ method: 'POST', url: `/api/tasks/${second.taskId}/deliverable`, payload: { saved: true } });
  expect(next.json().deliverable).toMatchObject({ version: 2, previousId: deliverableId });
});

test('已送达的回答在成员移出后重发，仍返回原来那条消息', async () => {
  const { application, http, group, card } = await askedInGroup(fake(), [], true);
  const research = application.bots.create({ name: '研究助手', purpose: '核对' }, 'research').bot;
  const first = await answer(http, card);
  expect(first.statusCode).toBe(202);
  await application.waitForTask(first.json().task.taskId, WAIT_MS);
  const revision = application.groups.get(group.groupId).revision;
  application.groups.update(group.groupId, { memberBotIds: [research.botId], expectedRevision: revision });
  const replay = await answer(http, card);
  expect(replay.statusCode).toBe(202);
  expect(replay.json().task.taskId).toBe(first.json().task.taskId);
});
