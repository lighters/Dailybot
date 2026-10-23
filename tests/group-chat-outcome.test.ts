import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { GroupChatService } from '../src/tasks/group-chat.js';
import { NO_CLOSING_MARK, groupConversationId } from '../src/contracts/group-chat.js';
import type { BotDefinition, TaskRecord, TaskStatus } from '../src/contracts/domain.js';

let dir: string, store: ProductStore, bots: BotService, tasks: TaskService, groups: GroupChatService;
let first: BotDefinition, second: BotDefinition;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-group-outcome-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  bots = new BotService(store);
  tasks = new TaskService(store, bots, 12, 1, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
  groups = new GroupChatService(store, bots, tasks);
  first = bots.create({ name: '整理助手', purpose: '整理' }, 'first').bot;
  second = bots.create({ name: '核对助手', purpose: '核对' }, 'second').bot;
});
afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});
function parent(mentions = [first.botId, second.botId]): TaskRecord {
  const group = groups.create({ memberBotIds: [first.botId, second.botId], requestId: 'group' });
  return groups.send(group.groupId, { content: '整理并核对', mentions, clientRequestId: 'send' });
}
function child(task: TaskRecord, bot: BotDefinition, status: TaskStatus, response = '已整理', error?: string) {
  const id = `child-${bot.botId}`;
  store.put('task', id, {
    ...task, taskId: id, runId: id, parentTaskId: task.taskId, botId: bot.botId, botSnapshot: bot,
    origin: 'delegation', status, response, error,
  });
}
function replies(task: TaskRecord) {
  return store.chat(groupConversationId(task.groupId!)).filter(message => message.taskId === task.taskId && message.role === 'assistant');
}

test('两位被点名却只执行一位：模型免收尾标记不能隐藏未完成状态和剩余成员', () => {
  const task = parent();
  child(task, first, 'succeeded');
  tasks.finish(task.taskId, 'succeeded', `${NO_CLOSING_MARK}预算不足，第二位未执行。`);
  const saved = tasks.get(task.taskId);
  expect(saved.status).toBe('failed');
  expect(saved.error).toContain('核对助手');
  expect(replies(task)).toHaveLength(1);
  expect(replies(task)[0].content).toContain('没有开始');
  expect(replies(task)[0].content).not.toContain('预算不足');
  expect(replies(task)[0].content).toContain('仅 @ 未完成的成员');
  expect(replies(task)[0].content).not.toContain(NO_CLOSING_MARK);
});

test.each(['failed', 'cancelled', 'running', 'queued'] as const)('成员 %s 时保留可靠状态，不把模型声称成功当完成', status => {
  const task = parent([first.botId]);
  child(task, first, status, '', status === 'failed' ? '连接失败' : undefined);
  tasks.finish(task.taskId, 'succeeded', NO_CLOSING_MARK);
  expect(tasks.get(task.taskId).status).toBe('failed');
  expect(replies(task)[0].content).toContain(first.name);
  expect(replies(task)[0].content).toContain('未完成');
  if (status === 'failed') expect(replies(task)[0].content).toContain('连接失败');
});

test('没有任何成员任务和空成员回复都不能成为免收尾的成功', () => {
  const task = parent([first.botId]);
  tasks.finish(task.taskId, 'succeeded', NO_CLOSING_MARK);
  expect(tasks.get(task.taskId).status).toBe('failed');
  expect(replies(task)[0].content).toContain('没有开始');
});

test('成员虽然标为成功却没有可见回复，不能静默结束', () => {
  const task = parent([first.botId]);
  child(task, first, 'succeeded', '  ');
  tasks.finish(task.taskId, 'succeeded', NO_CLOSING_MARK);
  expect(tasks.get(task.taskId).status).toBe('failed');
  expect(replies(task)[0].content).toContain('回复为空');
});

test('仅单成员成功且有回复，主持只给免收尾标记时才省略', () => {
  const task = parent([first.botId]);
  child(task, first, 'succeeded');
  tasks.finish(task.taskId, 'succeeded', ` ${NO_CLOSING_MARK}\n`);
  expect(tasks.get(task.taskId).status).toBe('succeeded');
  expect(replies(task)).toEqual([]);
});

test('即使单成员成功，免收尾标记后的补充正文仍然可见', () => {
  const task = parent([first.botId]);
  child(task, first, 'succeeded');
  tasks.finish(task.taskId, 'succeeded', `${NO_CLOSING_MARK}\n请核对年份。`);
  expect(tasks.get(task.taskId).status).toBe('succeeded');
  expect(replies(task).map(message => message.content)).toEqual(['请核对年份。']);
});

test('两位都成功也不能用免收尾标记隐藏主持的收尾', () => {
  const task = parent();
  child(task, first, 'succeeded');
  child(task, second, 'succeeded');
  tasks.finish(task.taskId, 'succeeded', NO_CLOSING_MARK);
  expect(tasks.get(task.taskId).status).toBe('succeeded');
  expect(replies(task)[0].content).toContain(first.name);
  expect(replies(task)[0].content).toContain(second.name);
});

test('无人被点名时标记后的主持正文仍显示', () => {
  const task = parent([]);
  tasks.finish(task.taskId, 'succeeded', `${NO_CLOSING_MARK}主持的回答`);
  expect(replies(task).map(message => message.content)).toEqual(['主持的回答']);
});

test('运行时失败原因不会被群聊状态汇总覆盖', () => {
  const task = parent();
  child(task, first, 'succeeded');
  tasks.finish(task.taskId, 'failed', '', '模型调用预算已用完');
  expect(tasks.get(task.taskId).error).toContain('模型调用预算已用完');
  expect(replies(task)[0].content).toContain('模型调用预算已用完');
  expect(replies(task)[0].content).toContain(second.name);
});

test('空主持回复不会成为成功的无声结果', () => {
  const task = parent([]);
  tasks.finish(task.taskId, 'succeeded', '  ');
  expect(tasks.get(task.taskId).status).toBe('failed');
  expect(replies(task)[0].content).toContain('没有返回可见回复');
});

test('已取消的群交办不会被迟到的投影改成失败或再发回复', () => {
  const task = parent();
  tasks.patch(task.taskId, { status: 'cancelled' });
  tasks.finish(task.taskId, 'succeeded', NO_CLOSING_MARK);
  expect(tasks.get(task.taskId).status).toBe('cancelled');
  expect(replies(task)).toEqual([]);
});

test('确认卡保留的交办清单也决定完成状态，未开始成员不能消失', () => {
  const task = parent([]);
  tasks.patch(task.taskId, {
    groupCardId: 'confirmed-card',
    plannedDelegations: [{ botId: first.botId, botName: first.name }, { botId: second.botId, botName: second.name }],
  });
  child(task, first, 'succeeded');
  tasks.finish(task.taskId, 'succeeded', NO_CLOSING_MARK);
  expect(tasks.get(task.taskId).status).toBe('failed');
  expect(replies(task)[0].content).toContain(`${second.name}：没有开始`);
});

test('普通单聊保留原有回复和状态，不解释群聊标记', () => {
  const main = bots.list().find(bot => bot.isMain)!;
  const task = tasks.send(main.botId, '说明这个标记', 'plain');
  tasks.finish(task.taskId, 'succeeded', NO_CLOSING_MARK);
  expect(tasks.get(task.taskId).status).toBe('succeeded');
  expect(store.chat(main.botId).at(-1)?.content).toBe(NO_CLOSING_MARK);
});
