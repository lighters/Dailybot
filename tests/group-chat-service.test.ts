import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { GroupChatService } from '../src/tasks/group-chat.js';
import { AppError, type BotDefinition } from '../src/contracts/domain.js';
import {
  GROUP_TRANSCRIPT_MESSAGES, GROUP_TRANSCRIPT_MESSAGE_MAX, GROUP_TRANSCRIPT_TOTAL_MAX, groupConversationId,
} from '../src/contracts/group-chat.js';

let dir: string, store: ProductStore, bots: BotService, tasks: TaskService, groups: GroupChatService;
let main: BotDefinition, meeting: BotDefinition, research: BotDefinition, weekly: BotDefinition, extra: BotDefinition;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-group-service-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  bots = new BotService(store);
  tasks = new TaskService(store, bots, 12, 1, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
  groups = new GroupChatService(store, bots, tasks);
  main = bots.list().find(bot => bot.isMain)!;
  meeting = bots.create({ name: '会议助手', purpose: '整理纪要' }, 'meeting').bot;
  research = bots.create({ name: '研究助手', purpose: '核对来源' }, 'research').bot;
  weekly = bots.create({ name: '周报助手', purpose: '写周报' }, 'weekly').bot;
  extra = bots.create({ name: '第四位', purpose: '多出来的' }, 'extra').bot;
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function rejects(fn: () => unknown, code: number, message?: string) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(code);
    if (message) expect((error as AppError).message).toContain(message);
    return;
  }
  throw new Error('expected rejection');
}
const finish = (taskId: string) => store.put('task', taskId, { ...tasks.get(taskId), status: 'succeeded' });

test('建群：1–3 位专业助手，主助手自动主持，默认名字由成员名拼成', () => {
  const group = groups.create({ memberBotIds: [meeting.botId, research.botId], requestId: 'g-1' });
  expect(group).toMatchObject({ hostBotId: main.botId, memberBotIds: [meeting.botId, research.botId], name: '会议助手、研究助手' });
  expect(groups.create({ memberBotIds: [meeting.botId, research.botId], requestId: 'g-1' }).groupId).toBe(group.groupId);
  expect(groups.list()).toHaveLength(1);
  expect(store.chat(groupConversationId(group.groupId)).map(m => m.role)).toEqual(['system']);
  rejects(() => groups.create({ memberBotIds: [], requestId: 'g-0' }), 400);
  rejects(() => groups.create({ memberBotIds: [meeting.botId, research.botId, weekly.botId, extra.botId], requestId: 'g-4' }), 400);
  rejects(() => groups.create({ memberBotIds: [main.botId], requestId: 'g-main' }), 400, '主助手');
  rejects(() => groups.create({ memberBotIds: [meeting.botId, meeting.botId], requestId: 'g-dup' }), 400);
  rejects(() => groups.create({ name: '名'.repeat(41), memberBotIds: [meeting.botId], requestId: 'g-long' }), 400);
  bots.beginArchive(weekly.botId);
  bots.finishArchive(weekly.botId);
  rejects(() => groups.create({ memberBotIds: [weekly.botId], requestId: 'g-archived' }), 409);
});

test('群消息：@ 只能是本群成员、去重保序，主助手的 @ 不算；消息写进群而不是主助手的单聊', () => {
  const group = groups.create({ memberBotIds: [meeting.botId, research.botId], requestId: 'g' });
  rejects(() => groups.send(group.groupId, { content: '你好', mentions: [weekly.botId], clientRequestId: 'm-out' }), 403);
  const task = groups.send(group.groupId, {
    content: '请整理纪要', mentions: [research.botId, main.botId, meeting.botId, research.botId], clientRequestId: 'm-1',
  });
  expect(task).toMatchObject({
    origin: 'group', botId: main.botId, groupId: group.groupId, groupRevision: 1,
    groupMentions: [research.botId, meeting.botId], history: [],
  });
  expect(task.delegationContext?.map(item => item.botId)).toEqual([meeting.botId, research.botId]);
  expect(store.chat(groupConversationId(group.groupId)).filter(m => m.role === 'user').map(m => m.content)).toEqual(['请整理纪要']);
  expect(store.chat(main.botId)).toEqual([]);
  // The same request id finds the same message; a different body under it is a conflict.
  expect(groups.send(group.groupId, {
    content: '请整理纪要', mentions: [research.botId, main.botId, meeting.botId, research.botId], clientRequestId: 'm-1',
  }).taskId).toBe(task.taskId);
  rejects(() => groups.send(group.groupId, { content: '别的', clientRequestId: 'm-1' }), 409);
});

test('一次一条：上一条还在进行时再发返回 409，结束后可以再发', () => {
  const group = groups.create({ memberBotIds: [meeting.botId], requestId: 'g' });
  const first = groups.send(group.groupId, { content: '第一条', clientRequestId: 'm-1' });
  rejects(() => groups.send(group.groupId, { content: '第二条', clientRequestId: 'm-2' }), 409, '还有助手在回复');
  rejects(() => groups.update(group.groupId, { memberBotIds: [research.botId], expectedRevision: 1 }), 409);
  rejects(() => groups.archive(group.groupId), 409);
  // A rename is not a member change: it never changes who a message asked.
  expect(groups.update(group.groupId, { name: '新名字', expectedRevision: 1 }).revision).toBe(2);
  finish(first.taskId);
  expect(groups.send(group.groupId, { content: '第二条', clientRequestId: 'm-2' }).groupRevision).toBe(2);
});

test('冻结群记录：最近 20 条、跳过撤回与系统行、每条与合计都有上限', () => {
  const group = groups.create({ memberBotIds: [meeting.botId], requestId: 'g' });
  const conversation = groupConversationId(group.groupId);
  for (let index = 0; index < GROUP_TRANSCRIPT_MESSAGES + 5; index += 1) store.message(conversation, 'user', `第${index}条`);
  store.message(conversation, 'user', '长'.repeat(GROUP_TRANSCRIPT_MESSAGE_MAX + 10));
  const task = groups.send(group.groupId, { content: '现在', clientRequestId: 'm-1' });
  const transcript = task.groupTranscript!;
  expect(transcript).toHaveLength(GROUP_TRANSCRIPT_MESSAGES);
  expect(transcript.every(entry => entry.speaker === '你')).toBe(true);
  expect(transcript.at(-1)).toMatchObject({ truncated: true });
  expect(transcript.at(-1)!.content).toHaveLength(GROUP_TRANSCRIPT_MESSAGE_MAX);
  expect(transcript.reduce((sum, entry) => sum + entry.content.length, 0)).toBeLessThanOrEqual(GROUP_TRANSCRIPT_TOTAL_MAX);
  expect(transcript.some(entry => entry.content === '现在')).toBe(false);
  // Members later in the same message read the same frozen record, not whatever the group says by then.
  finish(task.taskId);
  const recalled = store.chat(conversation).find(m => m.content === '第24条')!;
  store.recallMessage(recalled.id, conversation, undefined, new Date().toISOString());
  const next = groups.send(group.groupId, { content: '再来', clientRequestId: 'm-2' });
  expect(next.groupTranscript!.some(entry => entry.content === '第24条')).toBe(false);
});

test('归档后不能再发消息；群名与成员每改一次版本加一', () => {
  const group = groups.create({ memberBotIds: [meeting.botId], requestId: 'g' });
  rejects(() => groups.update(group.groupId, { name: '旧版本', expectedRevision: 9 }), 409);
  const changed = groups.update(group.groupId, { memberBotIds: [meeting.botId, research.botId], expectedRevision: 1 });
  expect(changed).toMatchObject({ revision: 2, memberBotIds: [meeting.botId, research.botId] });
  const archived = groups.archive(group.groupId);
  expect(archived.status).toBe('archived');
  rejects(() => groups.send(group.groupId, { content: '还在吗', clientRequestId: 'm-1' }), 409, '已归档');
});
