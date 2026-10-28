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
  expect(f.tasks.get(before.taskId).simulationRetryTaskId).toBe(retry.taskId);
  expect(f.tasks.retrySimulation(before.taskId, 'retry').taskId).toBe(retry.taskId);
  expect(f.tasks.retrySimulation(before.taskId, 'another-click').taskId).toBe(retry.taskId);
  expect(f.tasks.list(f.bot.botId)).toHaveLength(2);
  const specs = allToolSpecs();
  const visible = visibleToolNames(retry, { live: true, searchAvailable: true }, specs.map(spec => spec.name));
  expect(visible.has('library_read')).toBe(true);
  expect(specs.filter(spec => visible.has(spec.name)).every(spec => spec.effect === 'read')).toBe(true);
  f.tasks.finish(retry.taskId, 'succeeded', '合成真实结果');
  expect(f.tasks.retrySimulation(before.taskId, 'after-completion').taskId).toBe(retry.taskId);
  expect(f.tasks.get(before.taskId).response).toBe('（模拟回复）尚未连接真实模型');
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
