import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application, type AppOptions } from '../src/app/bootstrap.js';
import { familyCalls } from '../src/runtime/budget.js';
import { NO_CLOSING_MARK, groupConversationId, type GroupChat } from '../src/contracts/group-chat.js';
import type { BotDefinition, TaskRecord } from '../src/contracts/domain.js';
import type { TestHooks } from '../src/runtime/pi-adapter.js';

// Direction A: the main assistant hosts; @-mentioned members reply in order, each with its own group message.
let dir: string;
let app: Application | undefined;
let host: BotDefinition, meeting: BotDefinition, research: BotDefinition, group: GroupChat;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-group-runtime-'));
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function open(options: Partial<AppOptions> = {}, hooks: TestHooks = {}) {
  app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testSimulation: true,
    testHooks: hooks,
    ...options,
  });
  host = app.bots.list().find(bot => bot.isMain)!;
  meeting = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'meeting').bot;
  research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'research').bot;
  group = app.groups.create({ name: '发布准备群', memberBotIds: [meeting.botId, research.botId], requestId: 'group' });
  return app;
}
const said = (a: Application) =>
  a.store.chat(groupConversationId(group.groupId)).filter(m => m.role !== 'system').map(m => {
    const speaker = m.role === 'user' ? '你' : a.tasks.get(m.taskId!).botSnapshot.name;
    return `${speaker}：${m.content.split('\n')[0]}`;
  });
const children = (a: Application, parent: TaskRecord) => a.tasks.children(parent.taskId);

test('@ 两位成员：依次各回一条，后者拿到前者结果，主持收尾；成员单聊不受影响', async () => {
  const a = await open();
  const parent = a.groups.send(group.groupId, {
    content: '整理今天的纪要并核对风险', mentions: [meeting.botId, research.botId], clientRequestId: 'm-1',
  });
  await a.waitForTask(parent.taskId, 15_000);
  expect(a.tasks.get(parent.taskId).status).toBe('succeeded');
  const [first, second] = children(a, parent);
  expect([first.botId, second.botId]).toEqual([meeting.botId, research.botId]);
  for (const child of [first, second]) {
    expect(child).toMatchObject({ prompt: '整理今天的纪要并核对风险', history: [], groupId: group.groupId, origin: 'delegation' });
  }
  expect(second.priorDelegations?.[0]).toMatchObject({ botName: '会议助手', status: 'succeeded' });
  expect(said(a).map(line => line.split('：')[0])).toEqual(['你', '会议助手', '研究助手', 'Daily']);
  expect(said(a).at(-1)).toContain('模拟收尾');
  expect(a.store.chat(meeting.botId)).toEqual([]);
  expect(a.store.chat(research.botId)).toEqual([]);
  expect(a.store.chat(host.botId)).toEqual([]);
  // Host hand-off, two members and the closing: four requests, all on the message's shared limit.
  expect(familyCalls(a.store, a.tasks.get(parent.taskId))).toBe(4);
});

test('只 @ 一位且成功：不显示收尾，原文留在任务里', async () => {
  const a = await open();
  const parent = a.groups.send(group.groupId, { content: '查一下来源', mentions: [research.botId], clientRequestId: 'm-1' });
  await a.waitForTask(parent.taskId, 15_000);
  expect(said(a).map(line => line.split('：')[0])).toEqual(['你', '研究助手']);
  expect(a.tasks.get(parent.taskId).response?.startsWith(NO_CLOSING_MARK)).toBe(true);
});

test('只 @ 一位且消息只有一个字：模拟交办仍交给那位成员', async () => {
  const a = await open();
  const parent = a.groups.send(group.groupId, { content: '好', mentions: [research.botId], clientRequestId: 'm-1' });
  await a.waitForTask(parent.taskId, 15_000);
  expect(children(a, parent).map(child => child.botId)).toEqual([research.botId]);
  expect(said(a).map(line => line.split('：')[0])).toEqual(['你', '研究助手']);
});

test('没有 @：只有主持回答；文字点名只生成提议卡，确认后在群里交给那位成员', async () => {
  const a = await open();
  const plain = a.groups.send(group.groupId, { content: '明天谁发通知？', clientRequestId: 'm-1' });
  await a.waitForTask(plain.taskId, 15_000);
  expect(children(a, plain)).toEqual([]);
  expect(said(a).map(line => line.split('：')[0])).toEqual(['你', 'Daily']);
  const named = a.groups.send(group.groupId, { content: '让研究助手检查以前谁发过通知', clientRequestId: 'm-2' });
  await a.waitForTask(named.taskId, 15_000);
  expect(children(a, named)).toEqual([]);
  const [card] = a.proposals.listForBot(host.botId).filter(p => p.taskId === named.taskId);
  expect(card).toMatchObject({ tool: 'delegate_to_bot', status: 'pending' });
  const confirmed = a.proposals.confirm(card.proposalId, 'confirm-1');
  expect(confirmed.result?.summary).toBe('已在群里交给「研究助手」');
  const posted = a.tasks.get(confirmed.result!.taskId!);
  expect(posted).toMatchObject({ origin: 'group', groupMentions: [research.botId] });
  await a.waitForTask(posted.taskId, 15_000);
  expect(children(a, posted).map(child => child.botId)).toEqual([research.botId]);
  expect(a.proposals.confirm(card.proposalId, 'confirm-2').result?.taskId).toBe(posted.taskId);
});

test('预算不够再交给下一位时，群交办失败并明确显示未开始成员和共享预算原因', async () => {
  const a = await open({ maxRequests: 3 });
  const parent = a.groups.send(group.groupId, {
    content: '整理并核对', mentions: [meeting.botId, research.botId], clientRequestId: 'm-1',
  });
  await a.waitForTask(parent.taskId, 15_000);
  expect(children(a, parent).map(child => child.botId)).toEqual([meeting.botId]);
  expect(a.tasks.get(parent.taskId).status).toBe('failed');
  expect(a.tasks.get(parent.taskId).error).toContain('共享模型调用预算已用完');
  expect(said(a).at(-1)).toContain('研究助手：没有开始');
  expect(familyCalls(a.store, a.tasks.get(parent.taskId))).toBe(3);
});

test('停止一位成员只停它，后面的照常；停止整条消息停掉所有人', async () => {
  let stopFirst = true;
  const hooks: TestHooks = {
    afterHandoffAdmitted: async runId => {
      if (!app || !stopFirst) return;
      stopFirst = false;
      const [child] = app.tasks.children(runId);
      await app.cancelTask(child.taskId);
    },
  };
  const a = await open({}, hooks);
  const parent = a.groups.send(group.groupId, {
    content: '整理并核对', mentions: [meeting.botId, research.botId], clientRequestId: 'm-1',
  });
  await a.waitForTask(parent.taskId, 15_000);
  expect(children(a, parent).map(child => [child.botId, child.status])).toEqual([
    [meeting.botId, 'cancelled'], [research.botId, 'succeeded'],
  ]);
  expect(said(a).map(line => line.split('：')[0])).toEqual(['你', '研究助手', 'Daily']);
  expect(a.tasks.get(parent.taskId).status).toBe('failed');
  expect(a.tasks.get(parent.taskId).error).toContain('会议助手：已停止');

  hooks.afterHandoffAdmitted = async runId => {
    if (app) await app.cancelTask(runId);
  };
  const next = a.groups.send(group.groupId, {
    content: '再来一遍', mentions: [meeting.botId, research.botId], clientRequestId: 'm-2',
  });
  await a.waitForTask(next.taskId, 15_000);
  expect(a.tasks.get(next.taskId).status).toBe('cancelled');
  expect(children(a, next).map(child => [child.botId, child.status])).toEqual([[meeting.botId, 'cancelled']]);
  // Stopped, the group takes the next message.
  expect(() => a.groups.send(group.groupId, { content: '好了吗', clientRequestId: 'm-3' })).not.toThrow();
});

test('归档的群不能再交给成员；准入时核对群仍在', async () => {
  const a = await open({ delayMs: 60_000 });
  const parent = a.groups.send(group.groupId, { content: '慢慢来', clientRequestId: 'm-1' });
  expect(() => a.groups.archive(group.groupId)).toThrow('先停止');
  await a.cancelTask(parent.taskId);
  expect(a.groups.archive(group.groupId).status).toBe('archived');
  expect(() => a.handoffs.admit(parent.taskId, { botId: meeting.botId, objective: 'x' })).toThrow();
});

test('群里还有消息在进行时确认提议卡：卡保持待确认，消息结束后再确认才发出', async () => {
  const a = await open();
  const named = a.groups.send(group.groupId, { content: '让研究助手检查以前谁发过通知', clientRequestId: 'm-1' });
  await a.waitForTask(named.taskId, 15_000);
  const [card] = a.proposals.listForBot(host.botId).filter(p => p.taskId === named.taskId);
  const busy = a.groups.send(group.groupId, { content: '慢一点', clientRequestId: 'm-2' });
  expect(() => a.proposals.confirm(card.proposalId, 'confirm-busy')).toThrow('还有助手在回复');
  expect(a.proposals.get(card.proposalId).status).toBe('pending');
  await a.waitForTask(busy.taskId, 15_000);
  expect(a.proposals.confirm(card.proposalId, 'confirm-later').status).toBe('confirmed');
});

test('撤回的群消息连同成员的回复都不进入之后的群记录', async () => {
  const a = await open();
  const first = a.groups.send(group.groupId, { content: '第一件事', mentions: [meeting.botId], clientRequestId: 'm-1' });
  await a.waitForTask(first.taskId, 15_000);
  const conversation = groupConversationId(group.groupId);
  const [mine] = a.store.chat(conversation).filter(m => m.taskId === first.taskId && m.role === 'user');
  await a.recallMessage(host.botId, mine.id, conversation);
  const next = a.groups.send(group.groupId, { content: '第二件事', clientRequestId: 'm-2' });
  expect(next.groupTranscript).toEqual([]);
});

async function finishedPlain(a: Application, requestId: string): Promise<TaskRecord> {
  const task = a.groups.send(group.groupId, { content: '大家看看', clientRequestId: requestId });
  return a.waitForTask(task.taskId, 15_000);
}
function groupCard(a: Application, task: TaskRecord, delegations: { botId: string; objective: string }[]) {
  return a.proposals.create({
    runId: task.runId, taskId: task.taskId, botId: host.botId, tool: 'delegate_to_bot', args: { delegations },
    instruction: '大家看看', summary: '交给群里的成员',
  });
}

test('确认的交办在群里标明来源：任务记下卡片，群记录里的说话人不是你的原话', async () => {
  const a = await open();
  const card = groupCard(a, await finishedPlain(a, 'm-1'), [{ botId: research.botId, objective: '核对来源' }]);
  const posted = a.tasks.get(a.proposals.confirm(card.proposalId, 'c-1').result!.taskId!);
  expect(posted).toMatchObject({ groupCardId: card.proposalId, prompt: '核对来源' });
  await a.waitForTask(posted.taskId, 15_000);
  const next = a.groups.send(group.groupId, { content: '然后呢', clientRequestId: 'm-2' });
  expect(next.groupTranscript?.find(entry => entry.content === '核对来源')?.speaker).toBe('你确认的交办');
});

test('交办卡的目标合起来超过群消息上限，或成员已被移出：卡片失败并写明原因，不发消息', async () => {
  const a = await open();
  const task = await finishedPlain(a, 'm-1');
  const long = groupCard(a, task, [
    { botId: meeting.botId, objective: '纪'.repeat(4500) }, { botId: research.botId, objective: '核'.repeat(4500) },
  ]);
  expect(a.proposals.confirm(long.proposalId, 'c-1')).toMatchObject({ status: 'failed', error: expect.stringContaining('太长') });
  const removed = groupCard(a, task, [{ botId: research.botId, objective: '核对来源' }]);
  a.groups.update(group.groupId, { memberBotIds: [meeting.botId], expectedRevision: 1 });
  const failed = a.proposals.confirm(removed.proposalId, 'c-2');
  expect(failed).toMatchObject({ status: 'failed', error: expect.stringContaining('不在群里') });
  expect(a.groups.runs(group.groupId).filter(run => run.origin === 'group')).toHaveLength(1);
});

test('撤回一条群消息时，后来引用了它的成员回复的消息也失去引用文字', async () => {
  const a = await open();
  const first = a.groups.send(group.groupId, { content: '第一件事', mentions: [meeting.botId], clientRequestId: 'm-1' });
  await a.waitForTask(first.taskId, 15_000);
  const conversation = groupConversationId(group.groupId);
  const reply = a.store.chat(conversation).find(m => m.role === 'assistant' && m.taskId !== first.taskId)!;
  const quoting = a.groups.send(group.groupId, { content: '接着说', clientRequestId: 'm-2', quoteMessageId: reply.id });
  expect(quoting.quote?.content).not.toBe('');
  await a.waitForTask(quoting.taskId, 15_000);
  const [mine] = a.store.chat(conversation).filter(m => m.taskId === first.taskId && m.role === 'user');
  await a.recallMessage(host.botId, mine.id, conversation);
  expect(a.tasks.get(quoting.taskId).quote).toMatchObject({ content: '', recalledAt: expect.any(String) });
});

test('后一位成员的交办被拒时，群里写明原因，而不只是“没有开始”', async () => {
  let renamed = false;
  const a = await open({}, {
    afterHandoffAdmitted: async () => {
      if (renamed) return;
      renamed = true;
      const current = app!.bots.get(research.botId);
      app!.bots.update(research.botId, current.profileVersion, { purpose: '核对风险与来源' });
    },
  });
  const parent = a.groups.send(group.groupId, {
    content: '整理并核对', mentions: [meeting.botId, research.botId], clientRequestId: 'm-1',
  });
  await a.waitForTask(parent.taskId, 15_000);
  const done = a.tasks.get(parent.taskId);
  expect(done.status).toBe('failed');
  expect(done.error).toContain('研究助手：没有开始：目标 Bot 版本已更新');
});
