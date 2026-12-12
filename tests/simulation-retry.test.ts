import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import type { ModelSelection } from '../src/contracts/domain.js';
import { visibleToolNames, allToolSpecs } from '../src/tools/registry.js';

const fixtures: { dir: string; store: ProductStore }[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    fixture.store.close();
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-simulation-retry-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  fixtures.push({ dir, store });
  const bots = new BotService(store);
  const bot = bots.create({ name: '重答验收' }, 'bot').bot;
  let selection: ModelSelection = { mode: 'simulation', providerId: 'faux', modelId: 'faux-1' };
  const tasks = new TaskService(store, bots, undefined, 1, () => selection);
  const source = tasks.send(bot.botId, '整理这份合成资料', 'original');
  tasks.patch(source.taskId, {
    libraryContext: [{ id: 'file', title: '原附件', content: '原始冻结内容', attachment: true }],
    librarySnapshot: [{ noteId: 'file', revision: 1, title: '原附件', length: 6, contentHash: 'frozen' }],
    quote: { messageId: 'quote', role: 'user', content: '原始引用' },
  });
  tasks.finish(source.taskId, 'succeeded', '（模拟回复）尚未连接真实模型');
  return {
    tasks, store, bots, bot, source, dir,
    connect() { selection = { mode: 'chatgpt', providerId: 'fixture', modelId: 'fixture-1' }; },
  };
}

test('a pending disconnect, revoked source or account change blocks new requests and re-answers before spending', async () => {
  const f = await setup();
  const connectorId = 'gitee';
  const botId = f.bot.botId;
  const appSource = { connectorId, resource: 'team/widgets', revision: 1 };
  const install = { connectorId, connectionRevision: 1, status: 'connected', principalKey: 'gitee:test' };
  const grant = (resources: string[]) =>
    f.store.put('connector-grant', `${botId}:gitee`, { botId, connectorId, resources });
  f.store.put('connector-install', connectorId, install);
  grant([appSource.resource]);
  const source = f.tasks.send(botId, '整理本周工作', 'with-app', { appSource });
  f.tasks.finish(source.taskId, 'succeeded', '（模拟回复）示例');
  f.connect();
  f.store.put('connector-change', connectorId, { kind: 'uninstall', connectionRevision: 1 });
  expect(() => f.tasks.send(botId, '整理本周工作', 'waiting', { appSource })).toThrow('断开');
  f.store.remove('connector-change', connectorId);
  grant(['team/docs']);
  expect(() => f.tasks.retrySimulation(source.taskId, 'revoked')).toThrow('重新选择');
  grant([appSource.resource]);
  f.store.put('connector-install', connectorId, { ...install, connectionRevision: 2 });
  expect(() => f.tasks.retrySimulation(source.taskId, 'different')).toThrow('重新选择');
  expect(f.tasks.get(source.taskId).simulationRetryTaskId).toBeUndefined();
  f.store.put('connector-install', connectorId, install);
  const retry = f.tasks.retrySimulation(source.taskId, 'restored');
  expect(retry.appSource).toEqual(appSource);
  grant([]);
  expect(f.tasks.retrySimulation(source.taskId, 'receipt').taskId).toBe(retry.taskId);
});

test('simulation re-answer freezes original material and admits one live read-only task across repeated intents', async () => {
  const f = await setup();
  f.connect();
  const before = f.tasks.get(f.source.taskId);
  const retry = f.tasks.retrySimulation(f.source.taskId, 'retry');
  expect(retry.simulationRetryOf).toBe(before.taskId);
  expect(retry.model?.mode).toBe('chatgpt');
  expect(retry.libraryContext).toEqual(before.libraryContext);
  expect(retry.librarySnapshot).toEqual(before.librarySnapshot);
  expect(retry.quote).toEqual(before.quote);
  expect(retry.history).toEqual(before.history);
  expect(retry.prompt).toBe(before.prompt);
  expect(retry.goalContext).toBeUndefined();
  expect(retry.goalsOmitted).toBeUndefined();
  expect(f.tasks.get(before.taskId).simulationRetryTaskId).toBe(retry.taskId);
  expect(f.tasks.retrySimulation(before.taskId, 'retry').taskId).toBe(retry.taskId);
  expect(f.tasks.retrySimulation(before.taskId, 'another-click').taskId).toBe(retry.taskId);
  expect(f.tasks.list(f.bot.botId)).toHaveLength(2);
  const specs = allToolSpecs();
  const visible = visibleToolNames(retry, { live: true, searchAvailable: true }, specs.map(spec => spec.name));
  expect(visible.has('library_read')).toBe(true);
  expect(visible.has('propose_goal')).toBe(false);
  expect(visible.has('publish_digest')).toBe(false);
  expect(specs.filter(spec => visible.has(spec.name)).every(spec => spec.effect === 'read')).toBe(true);
  f.tasks.finish(retry.taskId, 'succeeded', '合成真实结果');
  expect(f.tasks.retrySimulation(before.taskId, 'after-completion').taskId).toBe(retry.taskId);
  expect(f.tasks.get(before.taskId).response).toBe('（模拟回复）尚未连接真实模型');
});

test('simulation re-answer keeps the original goal snapshot after the live goal changes', async () => {
  const f = await setup();
  const frozen = {
    goalId: 'goal', revision: 1, title: '原目标', doneWhen: '用户说停', deliverable: '一页纸', nextStep: '原下一步',
  };
  const assignment = { goalId: frozen.goalId, revision: frozen.revision };
  f.tasks.patch(f.source.taskId, { goalContext: [frozen], goalsOmitted: 2, goalAssignment: assignment });
  f.store.put('goal', frozen.goalId, {
    ...frozen, botId: f.bot.botId, revision: 2, title: '连接后已修改的目标', nextStep: '新的下一步', status: 'active',
    sourceTaskId: f.source.taskId, createdAt: f.source.createdAt, updatedAt: f.source.updatedAt,
  });
  f.connect();

  const retry = f.tasks.retrySimulation(f.source.taskId, 'with-goal');
  expect(retry.goalContext).toEqual([frozen]);
  expect(retry.goalAssignment).toEqual(assignment);
  expect(retry.goalsOmitted).toBe(2);
});

test('a failed read-only simulation re-answer cannot regain write tools through resend', async () => {
  const f = await setup();
  f.connect();
  const retry = f.tasks.retrySimulation(f.source.taskId, 'retry');
  f.tasks.finish(retry.taskId, 'failed', undefined, '合成连接失败');

  expect(() => f.tasks.send(f.bot.botId, retry.prompt, 'resend-reanswer', { resendOf: retry.taskId })).toThrow('只读重答');
  expect(f.tasks.list(f.bot.botId)).toHaveLength(2);
});

test('simulation re-answer requires a completed own simulated chat and a live connection', async () => {
  const f = await setup();
  expect(() => f.tasks.retrySimulation(f.source.taskId, 'offline')).toThrow('连接');
  f.connect();
  const live = f.tasks.send(f.bot.botId, '真实消息', 'live');
  f.tasks.finish(live.taskId, 'succeeded', '真实结果');
  expect(() => f.tasks.retrySimulation(live.taskId, 'not-simulated')).toThrow('模拟');
  const pending = f.tasks.send(f.bot.botId, '未结束', 'pending');
  expect(() => f.tasks.retrySimulation(pending.taskId, 'pending-retry')).toThrow();
  f.bots.beginArchive(f.bot.botId);
  f.bots.finishArchive(f.bot.botId);
  expect(() => f.tasks.retrySimulation(f.source.taskId, 'archived')).toThrow('归档');
});

test('recalling the simulated request recalls and cancels its pending real re-answer', async () => {
  const f = await setup();
  f.connect();
  const retry = f.tasks.retrySimulation(f.source.taskId, 'retry');
  const message = f.tasks.chat(f.bot.botId).find(message => message.taskId === f.source.taskId && message.role === 'user');
  expect(message).toBeDefined();
  const recalled = f.tasks.recall(f.bot.botId, message!.id);
  expect(recalled.alsoStop).toContain(retry.taskId);
  expect(f.tasks.get(retry.taskId).messageRecalledAt).toBeTruthy();
  expect(f.tasks.get(retry.taskId).cancellationPending).toBe(true);
  expect(() => f.tasks.retrySimulation(f.source.taskId, 'after-recall')).toThrow('撤回');
});

test('admission link and outbox survive reopening without a duplicate re-answer', async () => {
  const f = await setup();
  f.connect();
  const retry = f.tasks.retrySimulation(f.source.taskId, 'retry');
  f.store.close();
  const reopened = new ProductStore(join(f.dir, 'product.sqlite'));
  fixtures.at(-1)!.store = reopened;
  const tasks = new TaskService(reopened, new BotService(reopened), undefined, 1);
  expect(tasks.retrySimulation(f.source.taskId, 'after-restart').taskId).toBe(retry.taskId);
  expect(tasks.get(f.source.taskId).simulationRetryTaskId).toBe(retry.taskId);
  const outbox = reopened.db.prepare('SELECT state FROM outbox WHERE run_id=?').get(retry.taskId);
  expect(outbox).toEqual({ state: 'pending' });
});
