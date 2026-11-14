import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { HandoffService } from '../src/tasks/handoff.js';
import { MAX_DELEGATIONS, fauxDelegationArgs, namedDelegation } from '../src/bots/delegation-intent.js';
import {
  AppError, TRUNCATED_RESULT_NOTE, taskDelegations, type BotDefinition, type TaskRecord,
} from '../src/contracts/domain.js';
import { buildModelInput } from '../src/runtime/instructions.js';
import { INSTRUCTION_LIMITS } from '../src/bots/action-guard.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';

// G10 B1: one request may name up to three assistants; they run one after another.
let dir: string, store: ProductStore, bots: BotService, tasks: TaskService, handoffs: HandoffService;
let main: BotDefinition, researcher: BotDefinition, editor: BotDefinition, checker: BotDefinition, writer: BotDefinition;
let app: Application | undefined;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-multi-handoff-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  bots = new BotService(store);
  tasks = new TaskService(store, bots, 9, 17, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
  handoffs = new HandoffService(store, tasks, bots);
  main = bots.list().find(bot => bot.isMain)!;
  researcher = bots.create({ name: '小研', purpose: '研究本次资料' }, 'researcher').bot;
  editor = bots.create({ name: '小会', purpose: '准备会议材料' }, 'editor').bot;
  checker = bots.create({ name: '小核', purpose: '核对风险' }, 'checker').bot;
  writer = bots.create({ name: '小写', purpose: '写稿' }, 'writer').bot;
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  store.close();
  await rm(dir, { recursive: true, force: true });
});
function parent(prompt: string): TaskRecord {
  const task = tasks.send(main.botId, prompt, `parent-${tasks.list().length}`);
  const context = [researcher, editor, checker, writer]
    .map(({ botId, name, purpose, profileVersion }) => ({ botId, name, purpose, profileVersion }));
  return tasks.patch(task.taskId, { delegationContext: context });
}
function errorCode(fn: () => unknown, code: number) {
  try {
    fn();
    throw new Error('expected rejection');
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(code);
  }
}
function settle(taskId: string, response: string) {
  store.put('task', taskId, { ...tasks.get(taskId), status: 'succeeded', response });
}

test('一句话点名两个助手时按顺序拆成两项交办', () => {
  const task = parent('让小研整理这次资料，再让小会准备会议提纲');
  expect(namedDelegation(task)).toEqual({
    targets: [
      { candidate: expect.objectContaining({ botId: researcher.botId }), objective: '整理这次资料' },
      { candidate: expect.objectContaining({ botId: editor.botId }), objective: '准备会议提纲' },
    ],
  });
  const three = parent('请小研负责整理资料，然后交给小会准备提纲，最后让小核核对风险');
  expect(fauxDelegationArgs(three)).toEqual({
    delegations: [
      { botId: researcher.botId, objective: '整理资料' },
      { botId: editor.botId, objective: '准备提纲' },
      { botId: checker.botId, objective: '核对风险' },
    ],
  });
});

test('交办句之后的正文是给每位助手的材料，不只属于最后一位（D5）', () => {
  const memo = '纪要如下。周一上线帮助页，小李负责，日期待定；风险是截图尚未完成。请大家周五前反馈。';
  const task = parent(`让小研整理这段纪要的行动项，再请小会列出其中的风险。${memo}`);
  expect(namedDelegation(task)).toEqual({
    targets: [
      { candidate: expect.objectContaining({ botId: researcher.botId }), objective: '整理这段纪要的行动项' },
      { candidate: expect.objectContaining({ botId: editor.botId }), objective: '列出其中的风险' },
    ],
    material: memo,
  });
  // A sentence that goes on to name another assistant is still part of the chain.
  expect(namedDelegation(parent('让小研整理纪要。再让小核核对风险。'))).toEqual({
    targets: [
      { candidate: expect.objectContaining({ botId: researcher.botId }), objective: '整理纪要' },
      { candidate: expect.objectContaining({ botId: checker.botId }), objective: '核对风险。' },
    ],
  });
  // A pasted text after a blank line is material too, for one assistant as for several; a single line break is not
  // a boundary, so a constraint on the next line stays in the objective.
  expect(namedDelegation(parent('让小写写一段周报\n不要编造负责人\n\n本周：上线帮助页；修复截图'))).toEqual({
    targets: [{ candidate: expect.objectContaining({ botId: writer.botId }), objective: '写一段周报\n不要编造负责人' }],
    material: '本周：上线帮助页；修复截图',
  });
  // Nothing after the last sentence: no material, and the objective keeps its own full stop as before.
  expect(namedDelegation(parent('让小研整理这次资料，再让小会准备会议提纲。'))).toEqual({
    targets: [
      { candidate: expect.objectContaining({ botId: researcher.botId }), objective: '整理这次资料' },
      { candidate: expect.objectContaining({ botId: editor.botId }), objective: '准备会议提纲。' },
    ],
  });
});

test('材料里还有一句交办时先问，不悄悄丢掉后面点名的助手（D5）', () => {
  // A sentence between two hand-offs would otherwise end the chain and bury the second assistant in the material.
  const between = namedDelegation(parent('让小研整理纪要！要快。再让小会核对风险。'));
  expect(between).toEqual({ question: '材料里还有一句交办（“再让小会核对风险”），请把要交办的事都写在前面，材料放在最后。' });
  // A misspelt name after a full stop is asked about, as it was after a comma.
  expect(namedDelegation(parent('让小研整理纪要。再让研究助理核对风险。纪要如下。'))).toHaveProperty('question');
  // A closing quote that lands at the start of the material does not hide the hand-off behind it.
  expect(namedDelegation(parent('让小研整理“纪要。”再让小会核对。'))).toHaveProperty('question');
  // Memo sentences that merely start with 请 and name nobody are material, not a hand-off.
  expect(namedDelegation(parent('让小研整理纪要。请大家周五前反馈。'))).toEqual({
    targets: [{ candidate: expect.objectContaining({ botId: researcher.botId }), objective: '整理纪要' }],
    material: '请大家周五前反馈。',
  });
});

test('两位助手都收到交办句之后的材料，各自的目标不变（D5）', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting').bot;
  app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'bot-research');
  const memo = '纪要如下。周一上线帮助页，小李负责，日期待定；风险是截图尚未完成。';
  const request = app.tasks.send(lead.botId, `让会议助手整理这段纪要的行动项，再请研究助手列出其中的风险。${memo}`, 'multi-memo');
  await app.waitForTask(request.taskId, 15_000);
  expect(app.tasks.get(request.taskId).status).toBe('succeeded');
  const children = app.tasks.children(request.taskId);
  expect(children.map(child => [child.botSnapshot.name, child.prompt, child.sharedMaterial?.content, child.status])).toEqual([
    ['会议助手', '整理这段纪要的行动项', memo, 'succeeded'],
    ['研究助手', '列出其中的风险', memo, 'succeeded'],
  ]);
  // The specialist's own chat shows the request it was given, memo included.
  const handed = app.store.chat(meeting.botId).find(message => message.taskId === children[0].taskId && message.role === 'user');
  expect(handed?.content).toBe(`整理这段纪要的行动项\n\n${memo}`);
});

test('模拟模式下超过指令上限的长消息仍交给两位助手（#67）', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting');
  app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'bot-research');
  const memo = `纪要如下。${'周一上线帮助页，小李负责，日期待定。'.repeat(40)}`;
  const prompt = `让会议助手整理这段纪要的行动项，再请研究助手列出其中的风险。${memo}`;
  expect(Array.from(prompt).length).toBeGreaterThan(INSTRUCTION_LIMITS.maxLength);
  const request = app.tasks.send(lead.botId, prompt, 'multi-long-memo');
  await app.waitForTask(request.taskId, 15_000);
  expect(app.tasks.get(request.taskId).status).toBe('succeeded');
  const children = app.tasks.children(request.taskId);
  expect(children.map(child => [child.botSnapshot.name, child.prompt, child.sharedMaterial?.content, child.status])).toEqual([
    ['会议助手', '整理这段纪要的行动项', memo, 'succeeded'],
    ['研究助手', '列出其中的风险', memo, 'succeeded'],
  ]);
});

test('超过上限、重复点名或后半句没有点名时先问，不交办', () => {
  expect(MAX_DELEGATIONS).toBe(3);
  const four = parent('让小研整理资料，再让小会准备提纲，再让小核核对风险，再让小写写稿');
  expect(namedDelegation(four)).toEqual({ question: expect.stringContaining('最多') });
  expect(namedDelegation(parent('让小研整理资料，再让小研核对来源'))).toHaveProperty('question');
  expect(namedDelegation(parent('让小研整理资料，并让我知道结果'))).toHaveProperty('question');
  expect(namedDelegation(parent('让小研整理资料，再让小会不要准备提纲'))).toHaveProperty('question');
  // A quoted sentence inside the objective is not a second handoff.
  expect(namedDelegation(parent('让小研翻译：他说，让小会核对资料'))).toEqual({ question: expect.stringContaining('冒号或引号') });
  // The picker's own format puts a colon right after the name; that one is not part of the work.
  expect(namedDelegation(parent('让「小研」负责：整理资料，再让「小会」负责：准备提纲'))).toEqual({
    targets: [
      { candidate: expect.objectContaining({ botId: researcher.botId }), objective: '整理资料' },
      { candidate: expect.objectContaining({ botId: editor.botId }), objective: '准备提纲' },
    ],
  });
  expect(namedDelegation(parent('让小研整理“周报”，再让小会准备提纲'))).toHaveProperty('question');
  // A reported sentence or any quote style before the joiner: ask rather than split it into a second handoff.
  for (const prompt of [
    '让小研：他说，让小会核对资料',
    '让小研负责：转述他说，让小会核对资料',
    '让小研翻译「他说，让小会核对资料」',
    '让小研翻译『他说，让小会核对资料』',
    '让小研翻译‘他说，让小会核对资料’',
  ]) expect(namedDelegation(parent(prompt))).toEqual({ question: expect.stringContaining('分不清') });
});

test('按用户点名的顺序逐个交办，前一个结束后下一个才能开始', () => {
  const task = parent('让小研整理这次资料，再让小会准备会议提纲');
  errorCode(() => handoffs.admit(task.taskId, { botId: editor.botId, objective: '准备会议提纲' }), 409);
  const first = handoffs.admit(task.taskId, { botId: researcher.botId, objective: '整理这次资料' });
  expect(first.prompt).toBe('整理这次资料');
  errorCode(() => handoffs.admit(task.taskId, { botId: editor.botId, objective: '准备会议提纲' }), 409);
  settle(first.taskId, '资料要点：A、B');
  const second = handoffs.admit(task.taskId, { botId: editor.botId, objective: '准备会议提纲' });
  expect(second.prompt).toBe('准备会议提纲');
  expect(second.priorDelegations).toEqual([{ botName: '小研', status: 'succeeded', response: '资料要点：A、B' }]);
  expect(buildModelInput(second)).toContain('资料要点：A、B');
  expect(taskDelegations(tasks.get(task.taskId))).toEqual([
    { childTaskId: first.taskId, botId: researcher.botId, botName: '小研' },
    { childTaskId: second.taskId, botId: editor.botId, botName: '小会' },
  ]);
  // A rollback to a version that reads only delegationResult still sees the first handoff.
  expect(tasks.get(task.taskId).delegationResult).toEqual({ childTaskId: first.taskId, botId: researcher.botId, botName: '小研' });
  // A replay after a crash finds the saved children instead of creating new ones.
  expect(handoffs.admit(task.taskId, { botId: researcher.botId, objective: '整理这次资料' }).taskId).toBe(first.taskId);
  expect(handoffs.admit(task.taskId, { botId: editor.botId, objective: '准备会议提纲' }).taskId).toBe(second.taskId);
  expect(handoffs.children(task.taskId)).toHaveLength(2);
  errorCode(() => handoffs.admit(task.taskId, { botId: checker.botId, objective: '核对风险' }), 403);
});

test('前一个助手的回复在输出上限处被截断时，下一个助手拿到的材料带截断说明', () => {
  const task = parent('让小研整理这次资料，再让小会准备会议提纲');
  const first = handoffs.admit(task.taskId, { botId: researcher.botId, objective: '整理这次资料' });
  store.put('task', first.taskId, { ...tasks.get(first.taskId), status: 'succeeded', response: '资料要点：A、', responseTruncated: true });
  const second = handoffs.admit(task.taskId, { botId: editor.botId, objective: '准备会议提纲' });
  expect(second.priorDelegations).toEqual([
    { botName: '小研', status: 'succeeded', response: `资料要点：A、\n${TRUNCATED_RESULT_NOTE}` },
  ]);
  expect(buildModelInput(second)).toContain(TRUNCATED_RESULT_NOTE);
});

test('旧任务只有 delegationResult 时仍能读出交办，也不会再交一次', () => {
  const task = parent('让小研整理这次资料');
  const child = handoffs.admit(task.taskId, { botId: researcher.botId, objective: '整理这次资料' });
  const receipt = { childTaskId: child.taskId, botId: researcher.botId, botName: '小研' };
  const legacy = { ...tasks.get(task.taskId), delegations: undefined, delegationResult: receipt };
  store.put('task', task.taskId, legacy);
  expect(taskDelegations(tasks.get(task.taskId))).toEqual([{ childTaskId: child.taskId, botId: researcher.botId, botName: '小研' }]);
  store.db.prepare('DELETE FROM requests WHERE key LIKE ?').run(`handoff:${task.taskId}%`);
  expect(handoffs.admit(task.taskId, { botId: researcher.botId, objective: '整理这次资料' }).taskId).toBe(child.taskId);
  expect(handoffs.children(task.taskId)).toHaveLength(1);
});

test('主助手依次交给两个助手，两份结果都回到主聊天的汇总里', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting');
  app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'bot-research');
  const request = app.tasks.send(lead.botId, '让会议助手整理今天的会议纪要，再让研究助手核对其中的风险', 'multi-1');
  await app.waitForTask(request.taskId, 15_000);
  const done = app.tasks.get(request.taskId);
  expect(done.status).toBe('succeeded');
  const children = app.tasks.children(request.taskId);
  expect(children.map(child => [child.botSnapshot.name, child.prompt, child.status])).toEqual([
    ['会议助手', '整理今天的会议纪要', 'succeeded'],
    ['研究助手', '核对其中的风险', 'succeeded'],
  ]);
  expect(children[1].priorDelegations?.[0]).toMatchObject({ botName: '会议助手', status: 'succeeded' });
  expect(done.response).toContain('会议助手');
  expect(done.response).toContain('研究助手');
});

function lastToolResult(context: Context): string {
  const last = context.messages.at(-1);
  if (!last || last.role !== 'toolResult') return '';
  return last.content.map(part => (part.type === 'text' ? part.text : '')).join('');
}

test('模型多加了一个用户没点名的助手：前面的结果保留，那一项如实报告为被拒绝', async () => {
  const handle = fauxProvider({
    provider: 'fake-multi',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'bot-research').bot;
  const prompt = '让会议助手整理今天的会议纪要';
  let toolResult = '';
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('delegate_to_bot', {
      delegations: [{ botId: meeting.botId, objective: '整理纪要' }, { botId: research.botId, objective: '核对风险' }],
      instruction: prompt,
    }, { id: 'd1' }), { stopReason: 'toolUse' }),
    async () => fauxAssistantMessage(fauxText('纪要：三项决定')),
    async (context: Context) => {
      toolResult = lastToolResult(context);
      return fauxAssistantMessage(fauxText('会议助手已整理纪要；研究助手没有被你点名，未交办。'));
    },
  ]);
  const request = app.tasks.send(lead.botId, prompt, 'multi-rejected');
  await app.waitForTask(request.taskId, 15_000);
  expect(app.tasks.get(request.taskId).status).toBe('succeeded');
  expect(app.tasks.children(request.taskId).map(child => child.botId)).toEqual([meeting.botId]);
  const parsed = JSON.parse(toolResult) as { results: { botId: string; status: string; response?: string; error?: string }[] };
  expect(parsed.results).toEqual([
    expect.objectContaining({ botId: meeting.botId, status: 'succeeded', response: '纪要：三项决定' }),
    { botId: research.botId, status: 'rejected', error: 'Bot 标识与用户指定的名称不一致' },
  ]);
});

test('需要确认的交办卡列出每位助手，确认后各发一次，再确认不重复', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 60_000, testSimulation: true });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'bot-research').bot;
  const request = app.tasks.send(lead.botId, '会议助手和研究助手分头看看这份材料', 'multi-card');
  const card = app.proposals.create({
    runId: request.runId, taskId: request.taskId, botId: lead.botId, tool: 'delegate_to_bot',
    args: { delegations: [{ botId: meeting.botId, objective: '整理纪要' }, { botId: research.botId, objective: '核对风险' }] },
    instruction: '会议助手和研究助手分头看看这份材料',
    summary: '交给「会议助手」：整理纪要；交给「研究助手」：核对风险',
  });
  const confirmed = app.proposals.confirm(card.proposalId, 'confirm-1');
  expect(confirmed.result?.summary).toBe('已交给「会议助手」、「研究助手」');
  app.proposals.confirm(card.proposalId, 'confirm-2');
  expect(app.tasks.list(meeting.botId).map(task => task.prompt)).toEqual(['整理纪要']);
  expect(app.tasks.list(research.botId).map(task => task.prompt)).toEqual(['核对风险']);
});

test('交办卡里有助手已归档时整张卡失败，一个都不发', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 60_000, testSimulation: true });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'bot-research').bot;
  const request = app.tasks.send(lead.botId, '会议助手和研究助手分头看看这份材料', 'multi-archived');
  const card = app.proposals.create({
    runId: request.runId, taskId: request.taskId, botId: lead.botId, tool: 'delegate_to_bot',
    args: { delegations: [{ botId: meeting.botId, objective: '整理纪要' }, { botId: research.botId, objective: '核对风险' }] },
    instruction: '会议助手和研究助手分头看看这份材料',
    summary: '交给「会议助手」：整理纪要；交给「研究助手」：核对风险',
  });
  app.bots.finishArchive(research.botId);
  const settled = app.proposals.confirm(card.proposalId, 'confirm-archived');
  expect(settled).toMatchObject({ status: 'failed', error: expect.stringContaining('已归档') });
  expect(app.tasks.list(meeting.botId)).toEqual([]);
});

test('模型把同一个助手写了两次：整次交办被拒绝，不开始任何一项', async () => {
  const handle = fauxProvider({
    provider: 'fake-dup',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting').bot;
  const prompt = '让会议助手整理今天的会议纪要';
  let toolResult = '';
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('delegate_to_bot', {
      delegations: [{ botId: meeting.botId, objective: '整理纪要' }, { botId: meeting.botId, objective: '整理纪要' }],
      instruction: prompt,
    }, { id: 'd1' }), { stopReason: 'toolUse' }),
    async (context: Context) => {
      toolResult = lastToolResult(context);
      return fauxAssistantMessage(fauxText('没有交办。'));
    },
  ]);
  const request = app.tasks.send(lead.botId, prompt, 'multi-duplicate');
  await app.waitForTask(request.taskId, 15_000);
  expect(JSON.parse(toolResult)).toEqual({ rejected: true, reason: '同一个助手在一次交办里只能出现一次' });
  expect(app.tasks.children(request.taskId)).toEqual([]);
});

test('交办卡里某项内容无效时整张卡失败，前面的也不发', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 60_000, testSimulation: true });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'bot-research').bot;
  const request = app.tasks.send(lead.botId, '会议助手和研究助手分头看看这份材料', 'multi-invalid');
  const card = app.proposals.create({
    runId: request.runId, taskId: request.taskId, botId: lead.botId, tool: 'delegate_to_bot',
    args: { delegations: [{ botId: meeting.botId, objective: '整理纪要' }, { botId: research.botId, objective: '' }] },
    instruction: '会议助手和研究助手分头看看这份材料',
    summary: '交给「会议助手」：整理纪要；交给「研究助手」：',
  });
  expect(app.proposals.confirm(card.proposalId, 'confirm-invalid')).toMatchObject({ status: 'failed' });
  expect(app.tasks.list(meeting.botId)).toEqual([]);
});

test('没有明确点名时，同一个助手写了两次也直接拒绝，不生成交办卡', async () => {
  const handle = fauxProvider({
    provider: 'fake-dup-card',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }],
  });
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testProviders: [handle.provider] });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting').bot;
  const prompt = '会议助手可以看看这份材料';
  let toolResult = '';
  handle.appendResponses([
    fauxAssistantMessage(fauxToolCall('delegate_to_bot', {
      delegations: [{ botId: meeting.botId, objective: '看材料' }, { botId: meeting.botId, objective: '看材料' }],
      instruction: prompt,
    }, { id: 'd1' }), { stopReason: 'toolUse' }),
    async (context: Context) => {
      toolResult = lastToolResult(context);
      return fauxAssistantMessage(fauxText('没有交办。'));
    },
  ]);
  const request = app.tasks.send(lead.botId, prompt, 'dup-card');
  await app.waitForTask(request.taskId, 15_000);
  expect(JSON.parse(toolResult)).toMatchObject({ rejected: true });
  expect(app.proposals.listForTask(request.taskId)).toEqual([]);
});

test('撤回交给几个助手的那条消息：每个助手聊天里那句交代也一起撤回', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 1, testSimulation: true });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对风险' }, 'bot-research').bot;
  const request = app.tasks.send(lead.botId, '让会议助手整理今天的私密纪要，再让研究助手核对其中的风险', 'recall-multi');
  await app.waitForTask(request.taskId, 15_000);
  const children = app.tasks.children(request.taskId);
  expect(children).toHaveLength(2);
  const original = app.tasks.chat(lead.botId).find(m => m.taskId === request.taskId && m.role === 'user')!;
  await app.recallMessage(lead.botId, original.id);
  for (const [bot, child] of [[meeting, children[0]], [research, children[1]]] as const) {
    const said = app.tasks.chat(bot.botId).find(m => m.taskId === child.taskId && m.role === 'user');
    expect(said?.recalledAt).toBeDefined();
    expect(app.tasks.get(child.taskId).messageRecalledAt).toBeDefined();
  }
});

test('第一个助手开始时，主任务记下整个顺序；卡片列出还在排队的助手', async () => {
  const task = parent('让小研整理这次资料，再让小会准备会议提纲，最后让小核核对风险');
  const first = handoffs.admit(task.taskId, { botId: researcher.botId, objective: '整理这次资料' });
  expect(tasks.get(task.taskId).plannedDelegations).toEqual([
    { botId: researcher.botId, botName: '小研' }, { botId: editor.botId, botName: '小会' }, { botId: checker.botId, botName: '小核' },
  ]);
  const { DelegationQueue } = await import('../web/src/Delegation');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const queue = (delegated = tasks.children(task.taskId)) =>
    renderToStaticMarkup(createElement(DelegationQueue, { task: tasks.get(task.taskId), delegated }));
  const running = queue();
  expect(running).toContain('小会');
  expect(running).toContain('小核');
  expect(running).toContain('等前面的助手完成');
  expect(running).not.toContain('小研');
  settle(first.taskId, '资料要点');
  // The main assistant is still working but nobody was handed the next part (refused, or it chose not to): no waiting claim.
  store.put('task', task.taskId, { ...tasks.get(task.taskId), status: 'running' });
  expect(queue()).toBe('');
  // A request that succeeded with fewer handoffs was the model's choice, and its reply says so: not a failure line.
  store.put('task', task.taskId, { ...tasks.get(task.taskId), status: 'succeeded' });
  expect(queue()).toBe('');
  store.put('task', task.taskId, { ...tasks.get(task.taskId), status: 'running' });
  tasks.finish(task.taskId, 'failed', undefined, '合成失败');
  const ended = queue();
  expect(ended).toContain('没有开始');
});

test('交给几个助手的确认卡写明确认后同时交出、彼此看不到结果；只交给一个时不写', async () => {
  const { ProposalCard } = await import('../web/src/ProposalCard');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const card = (delegations: { botId: string; objective: string }[]) => renderToStaticMarkup(createElement(ProposalCard, {
    proposal: {
      proposalId: 'p', runId: 'r', taskId: 't', botId: 'main', tool: 'delegate_to_bot', args: { delegations },
      instruction: '', summary: '交给小研、小会', status: 'pending', createdAt: '2026-10-22T00:00:00Z', updatedAt: '2026-10-22T00:00:00Z',
    },
    onConfirm: async () => {},
    onDismiss: async () => {},
  }));
  const two = card([{ botId: 'a', objective: '整理资料' }, { botId: 'b', objective: '准备提纲' }]);
  expect(two).toContain('同时交给');
  // The example the note gives must be one the parser hands off in order.
  const example = /“(让[^”]+)”/u.exec(two.replace(/&quot;/gu, '"'))![1]!.replace('会议助手……', '小研整理资料').replace('研究助手……', '小会准备提纲');
  expect(namedDelegation(parent(example))).toMatchObject({ targets: [{ candidate: { name: '小研' } }, { candidate: { name: '小会' } }] });
  expect(card([{ botId: 'a', objective: '整理资料' }])).not.toContain('同时交给');
});

test('确认交办卡后，原消息带的文件随交办发给每位助手，主助手自己的资料不跟过去', async () => {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 60_000, testSimulation: true });
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot-meeting').bot;
  app.library.import(lead.botId, { requestId: 'n', fileName: '主助手笔记.md', content: '只属于主助手' });
  const file = await app.library.attach(lead.botId, { requestId: 'f', fileName: '纪要原文.txt', content: '校验码 CARD-FILE-1' });
  const request = app.tasks.send(lead.botId, '会议助手看看这份材料', 'card-file', { attachmentIds: [file.id] });
  const card = app.proposals.create({
    runId: request.runId, taskId: request.taskId, botId: lead.botId, tool: 'delegate_to_bot',
    args: { delegations: [{ botId: meeting.botId, objective: '整理纪要' }] },
    instruction: '会议助手看看这份材料',
    summary: '交给「会议助手」：整理纪要',
  });
  app.proposals.confirm(card.proposalId, 'confirm-1');
  const [sent] = app.tasks.list(meeting.botId);
  const files = (sent.libraryContext ?? []).filter(note => note.attachment);
  expect(files.map(note => note.content)).toEqual(['校验码 CARD-FILE-1']);
  expect((sent.librarySnapshot ?? []).map(note => note.title)).toContain('纪要原文.txt');
  expect((sent.libraryContext ?? []).map(note => note.title)).not.toContain('主助手笔记.md');
});
