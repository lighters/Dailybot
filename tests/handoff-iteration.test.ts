import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { HandoffService } from '../src/tasks/handoff.js';
import { delegationIntent, fauxDelegationArgs } from '../src/bots/delegation-intent.js';
import { AppError, taskDelegations, type BotDefinition, type TaskRecord } from '../src/contracts/domain.js';

let dir: string, store: ProductStore, bots: BotService, tasks: TaskService, handoffs: HandoffService;
let main: BotDefinition, researcher: BotDefinition, editor: BotDefinition;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-handoff-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  bots = new BotService(store);
  tasks = new TaskService(store, bots, 9, 17, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
  handoffs = new HandoffService(store, tasks, bots);
  main = bots.list().find(bot => bot.isMain)!;
  researcher = bots.create({ name: '小研', purpose: '研究本次资料' }, 'researcher').bot;
  editor = bots.create({ name: '小会', purpose: '准备会议材料' }, 'editor').bot;
});
afterEach(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
function parent(prompt = '让小研整理这次资料', patch: Partial<TaskRecord> = {}) {
  const task = tasks.send(main.botId, prompt, `parent-${tasks.list().length}`);
  return tasks.patch(task.taskId, { delegationContext: [researcher, editor].map(({ botId, name, purpose, profileVersion }) => ({ botId, name, purpose, profileVersion })), ...patch });
}
function errorCode(fn: () => unknown, code: number) {
  try { fn(); throw new Error('expected rejection'); }
  catch (error) { expect(error).toBeInstanceOf(AppError); expect((error as AppError).statusCode).toBe(code); }
}

test.each([
  ['让小研整理这次资料', true],
  ['请让小研整理这次资料', true],
  ['交给小研整理这次资料', true],
  ['请小研负责整理这次资料', true],
  ['让小研整理这次资料？', false],
  ['能不能让小研整理这次资料', false],
  ['让小研整理这次资料好吗', false],
  ['让小研整理这次资料怎么样', false],
  ['交给小研整理资料会不会麻烦', false],
  ['不要让小研整理这次资料', false],
  ['请不要交给小研整理这次资料', false],
  ['别让小研整理这次资料', false],
  ['让小研整理这次资料，但不要真的委派', false],
  ['让小研整理这次资料，这只是举例', false],
  ['“让小研整理这次资料”', false],
  ['> 让小研整理这次资料', false],
  ['请总结“让小研整理这次资料”这个请求', false],
  ['把这句话改写一下：让小研整理这次资料', false],
  ['你之前说让小研整理这次资料', false],
  ['如果让小研整理这次资料会怎样', false],
])('current prompt intent: %s', (prompt, expected) => { expect(delegationIntent(prompt)).toBe(expected); });

test('faux fixture resolves only the current explicit unique name', () => {
  const task = parent();
  expect(fauxDelegationArgs(task)).toEqual({ delegations: [{ botId: researcher.botId, objective: '整理这次资料' }] });
  expect(fauxDelegationArgs({ ...task, prompt: '请小会负责准备会议提纲' })).toEqual({ delegations: [{ botId: editor.botId, objective: '准备会议提纲' }] });
  expect(fauxDelegationArgs({ ...task, prompt: '继续', history: [{ role: 'user', content: task.prompt }] })).toBeUndefined();
  expect(fauxDelegationArgs({ ...task, prompt: '让未知助手整理这次资料' })).toHaveProperty('question');
  expect(fauxDelegationArgs({ ...task, prompt: '让小研二号整理这次资料' })).toHaveProperty('question');
  expect(fauxDelegationArgs({ ...task, delegationContext: [...task.delegationContext!, { ...task.delegationContext![0], botId: 'duplicate' }] })).toHaveProperty('question');
  expect(fauxDelegationArgs({ ...task, prompt: '让小研整理这次资料，再交给小会准备会议' })).toEqual({ delegations: [
    { botId: researcher.botId, objective: '整理这次资料' }, { botId: editor.botId, objective: '准备会议' },
  ] });
});

test.each(['「小研」', '“小研”', '"小研"'])('balanced target quotes are explicit authority: %s', name => {
  const task = parent(`让${name}负责：根据资料整理待办。`);
  expect(delegationIntent(task.prompt)).toBe(true);
  expect(fauxDelegationArgs(task)).toEqual({ delegations: [{ botId: researcher.botId, objective: '根据资料整理待办。' }] });
  expect(handoffs.admit(task.taskId, { botId: researcher.botId, objective: '根据资料整理待办。' }).botId).toBe(researcher.botId);
  expect(fauxDelegationArgs({ ...task, prompt: '让「小研整理待办' })).toHaveProperty('question');
  expect(fauxDelegationArgs({ ...task, prompt: '“让小研负责：根据资料整理待办。”' })).toBeUndefined();
});

test('child admission freezes only parent materials and model with empty independent history', () => {
  store.message(researcher.botId, 'user', '专业 Bot 旧聊天不能分享');
  store.put('bot-library', 'target-secret', { id: 'target-secret', botId: researcher.botId, title: '目标私有资料', content: '禁止继承' });
  const task = parent(undefined, { history: [{ role: 'user', content: '主助手旧聊天不能分享' }],
    libraryContext: [{ id: 'source-v2', title: '本次资料', content: '提交时的原文', revision: 2, fileName: 'source.md', truncated: true }],
    routineContext: [{ id: 'routine-private', name: '旧计划', prompt: '不分享', revision: 1, schedule: { kind: 'interval', intervalMinutes: 5 }, paused: false }],
    model: { mode: 'chatgpt', providerId: 'openai', modelId: 'parent-model' }, status: 'running' });
  const child = handoffs.admit(task.taskId, { botId: researcher.botId, objective: '整理这次资料' });
  expect(child).toMatchObject({ botId: researcher.botId, parentTaskId: task.taskId, origin: 'delegation', prompt: '整理这次资料', status: 'queued',
    history: [], routineContext: [], delegationContext: [], maxRequests: 9, delayMs: 17, model: { mode: 'chatgpt', providerId: 'openai', modelId: 'parent-model' },
    libraryContext: [{ id: 'source-v2', title: '本次资料', content: '提交时的原文', revision: 2, fileName: 'source.md', truncated: true }] });
  expect(child.runId).toBe(child.taskId);
  expect(child.botSnapshot).toEqual(researcher);
  expect(taskDelegations(tasks.get(task.taskId))).toEqual([{ childTaskId: child.taskId, botId: researcher.botId, botName: '小研' }]);
  expect(store.chat(researcher.botId).filter(message => message.taskId === child.taskId)).toMatchObject([{ role: 'user', content: '整理这次资料' }]);
  expect(store.db.prepare('SELECT state FROM outbox WHERE run_id=?').get(child.runId)).toEqual({ state: 'pending' });
  task.libraryContext![0].content = '本地引用修改';
  tasks.patch(task.taskId, { libraryContext: [] });
  expect(tasks.get(child.taskId).libraryContext![0].content).toBe('提交时的原文');
  expect(handoffs.children(task.taskId).map(record => record.taskId)).toEqual([child.taskId]);
});

test('one parent replays the saved child identity and current result after restart and profile changes', () => {
  const task = parent();
  const args = { botId: researcher.botId, objective: '整理这次资料' };
  const child = handoffs.admit(task.taskId, args);
  tasks.patch(child.taskId, { status: 'succeeded', response: '已整理' });
  bots.update(researcher.botId, researcher.profileVersion, { name: '改名之后' });
  store.close(); store = new ProductStore(join(dir, 'product.sqlite')); bots = new BotService(store);
  tasks = new TaskService(store, bots, 4, 90); handoffs = new HandoffService(store, tasks, bots);
  expect(handoffs.admit(task.taskId, args)).toMatchObject({ taskId: child.taskId, status: 'succeeded', response: '已整理', botSnapshot: { name: '小研' } });
  expect(handoffs.children(task.taskId)).toHaveLength(1);
  expect(store.chat(researcher.botId).filter(message => message.taskId === child.taskId && message.role === 'user')).toHaveLength(1);
  errorCode(() => handoffs.admit(task.taskId, { ...args, objective: '重放改变的目标' }), 409);
  errorCode(() => handoffs.admit(task.taskId, { botId: editor.botId, objective: args.objective }), 403);
});

test('admission rolls child, user message, outbox and parent receipt back together', () => {
  const task = parent();
  store.db.exec("CREATE TRIGGER reject_handoff BEFORE INSERT ON requests WHEN NEW.key LIKE 'handoff:%' BEGIN SELECT RAISE(ABORT, 'fixture storage failure'); END");
  expect(() => handoffs.admit(task.taskId, { botId: researcher.botId, objective: '整理这次资料' })).toThrow('fixture storage failure');
  expect(handoffs.children(task.taskId)).toHaveLength(0);
  expect(taskDelegations(tasks.get(task.taskId))).toEqual([]);
  expect(store.chat(researcher.botId).filter(message => message.role === 'user')).toHaveLength(0);
  expect(store.db.prepare('SELECT count(*) AS n FROM outbox').get()).toEqual({ n: 1 });
  store.db.exec('DROP TRIGGER reject_handoff');
  expect(handoffs.admit(task.taskId, { botId: researcher.botId, objective: '整理这次资料' }).parentTaskId).toBe(task.taskId);
});

test('named target authority rejects wrong, unknown and duplicate targets without writes', () => {
  const task = parent();
  errorCode(() => handoffs.admit(task.taskId, { botId: editor.botId, objective: '整理这次资料' }), 403);
  const unknown = parent('让未知助手整理这次资料');
  errorCode(() => handoffs.admit(unknown.taskId, { botId: researcher.botId, objective: '整理这次资料' }), 409);
  const duplicate = bots.create({ name: '小研' }, 'duplicate').bot;
  const ambiguous = parent(undefined, { delegationContext: [researcher, duplicate].map(({ botId, name, purpose, profileVersion }) => ({ botId, name, purpose, profileVersion })) });
  errorCode(() => handoffs.admit(ambiguous.taskId, { botId: researcher.botId, objective: '整理这次资料' }), 409);
  const multiple = parent('让小研整理这次资料，再让小研核对来源');
  errorCode(() => handoffs.admit(multiple.taskId, { botId: researcher.botId, objective: '整理这次资料' }), 409);
  expect(tasks.list().some(record => record.origin === 'delegation')).toBe(false);
});

test('target must be snapshotted, active, current, in the same owner scope and not the parent', () => {
  const missing = parent(undefined, { delegationContext: [] });
  errorCode(() => handoffs.admit(missing.taskId, { botId: researcher.botId, objective: '整理' }), 409);
  const stale = parent();
  bots.update(researcher.botId, 1, { purpose: '新职责' });
  errorCode(() => handoffs.admit(stale.taskId, { botId: researcher.botId, objective: '整理' }), 409);
  researcher = bots.get(researcher.botId);
  const archived = parent(); bots.beginArchive(researcher.botId);
  errorCode(() => handoffs.admit(archived.taskId, { botId: researcher.botId, objective: '整理' }), 409);
  store.put('bot', researcher.botId, { ...researcher, ownerId: 'other-owner' });
  const foreign = parent();
  errorCode(() => handoffs.admit(foreign.taskId, { botId: researcher.botId, objective: '整理' }), 403);
  const self = parent(`让${main.name}整理这次资料`, { delegationContext: [{ botId: main.botId, name: main.name, purpose: main.purpose, profileVersion: main.profileVersion }] });
  errorCode(() => handoffs.admit(self.taskId, { botId: main.botId, objective: '整理' }), 403);
  expect(tasks.list().some(record => record.origin === 'delegation')).toBe(false);
});

test.each([
  { origin: 'routine' as const }, { origin: 'reply' as const }, { origin: 'delegation' as const },
  { parentTaskId: 'previous-parent' }, { status: 'succeeded' as const }, { status: 'failed' as const }, { status: 'cancelled' as const },
  { cancellationPending: true },
])('parent origin, lifecycle and recursion guard rejects %j', patch => {
  const task = parent(undefined, patch);
  expect(() => handoffs.admit(task.taskId, { botId: researcher.botId, objective: '整理' })).toThrow();
  expect(handoffs.children(task.taskId)).toHaveLength(0);
});

test('specialist and inherited or quoted requests cannot confer handoff authority', () => {
  const specialist = tasks.send(editor.botId, '让小研整理这次资料', 'specialist-parent');
  tasks.patch(specialist.taskId, { delegationContext: parent().delegationContext });
  errorCode(() => handoffs.admit(specialist.taskId, { botId: researcher.botId, objective: '整理' }), 403);
  for (const prompt of ['继续', '不要让小研整理这次资料', '“让小研整理这次资料”', '请改写：让小研整理这次资料']) {
    const denied = parent(prompt, { history: [{ role: 'user', content: '让小研整理这次资料' }] });
    errorCode(() => handoffs.admit(denied.taskId, { botId: researcher.botId, objective: '整理' }), 403);
  }
});

test('legacy origin defaults to chat, but cancelled parent rejects even a persisted replay', () => {
  const task = parent(undefined, { origin: undefined });
  const args = { botId: researcher.botId, objective: '整理' };
  const child = handoffs.admit(task.taskId, args);
  tasks.patch(task.taskId, { status: 'cancelled' });
  errorCode(() => handoffs.admit(task.taskId, args), 409);
  expect(handoffs.children(task.taskId).map(record => record.taskId)).toEqual([child.taskId]);
});
