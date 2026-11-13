import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductStore } from '../src/storage/product-store.js';
import { readBudgetSettings, updateBudgetSettings, shanghaiDayWindow, todayLiveCalls } from '../src/models/budget-settings.js';
import { RequestBudget } from '../src/runtime/budget.js';
import { ModelService } from '../src/models/service.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
const FROZEN_SHANGHAI_DAY = new Date('2026-10-13T02:00:00.000Z');
const opened: { dir: string; store: ProductStore }[] = [];
function setup() { const dir = mkdtempSync(join(tmpdir(), 'dailybot-budget-')); const store = new ProductStore(join(dir, 'product.sqlite')); opened.push({ dir, store }); return { dir, store }; }
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FROZEN_SHANGHAI_DAY);
});
afterEach(() => {
  vi.useRealTimers();
  for (const { dir, store } of opened.splice(0)) {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
function call(store: ProductStore, id: string, date: string, provider = 'openai', status = 'error') {
  store.db.prepare('INSERT INTO calls(id,run_id,status,usage,created_at,provider) VALUES(?,?,?,?,?,?)').run(id, 'run', status, null, date, provider);
}
test('Shanghai daily window includes UTC 16:00 start and excludes next day; all reserved/error calls count', () => {
  const { store } = setup(); const now = Date.parse('2026-10-13T02:00:00.000Z');
  expect(shanghaiDayWindow(now)).toEqual({ start: '2026-10-12T16:00:00.000Z', end: '2026-10-13T16:00:00.000Z' });
  call(store, 'old', '2026-10-12T15:59:59.999Z');
  call(store, 'start', '2026-10-12T16:00:00.000Z', 'openai', 'reserved');
  call(store, 'end', '2026-10-13T15:59:59.999Z');
  call(store, 'tomorrow', '2026-10-13T16:00:00.000Z');
  call(store, 'sim', '2026-10-13T02:00:00.000Z', 'faux');
  expect(todayLiveCalls(store, now)).toBe(2); expect(store.liveCalls()).toBe(4);
  expect(todayLiveCalls(store, Date.parse('2026-10-13T16:00:00.000Z'))).toBe(1);
});
test('defaults remove fixed-six cap and prior-day calls do not consume today budget', () => {
  const { store } = setup(); expect(readBudgetSettings(store)).toEqual({ dailyLiveRequests: 100, perTaskRequests: 12 });
  call(store, 'old', '2020-01-01T00:00:00.000Z');
  store.put('task', 'run', { status: 'running', maxRequests: 12 });
  for (let i = 0; i < 7; i++) new RequestBudget(store).reserve('run', 'openai');
  expect(todayLiveCalls(store)).toBe(7); expect(store.liveCalls()).toBe(8);
});
test('zero pauses only real calls and raising/lowering budget preserves all reservations', () => {
  const { store } = setup(); store.put('task', 'run', { status: 'running', maxRequests: 20 });
  const runtime = new RequestBudget(store);
  updateBudgetSettings(store, { dailyLiveRequests: 0, perTaskRequests: 12 });
  expect(() => runtime.reserve('run', 'openai')).toThrow('已暂停'); runtime.reserve('run', 'faux');
  updateBudgetSettings(store, { dailyLiveRequests: 2, perTaskRequests: 12 });
  runtime.reserve('run', 'openai'); runtime.reserve('run', 'openai');
  expect(() => runtime.reserve('run', 'openai')).toThrow('今日 2 次');
  updateBudgetSettings(store, { dailyLiveRequests: 1, perTaskRequests: 12 });
  expect(() => runtime.reserve('run', 'openai')).toThrow('今日 1 次');
  updateBudgetSettings(store, { dailyLiveRequests: 3, perTaskRequests: 12 }); runtime.reserve('run', 'openai');
  expect(store.liveCalls()).toBe(3); expect(store.calls()).toBe(4);
});
test('budget validation rejects coercion, missing values, arrays, extra keys and out-of-range settings', () => {
  const { store } = setup();
  for (const input of [null, [], {}, { dailyLiveRequests: '100', perTaskRequests: 12 }, { dailyLiveRequests: -1, perTaskRequests: 12 }, { dailyLiveRequests: 100001, perTaskRequests: 12 }, { dailyLiveRequests: 1.5, perTaskRequests: 12 }, { dailyLiveRequests: 100, perTaskRequests: 0 }, { dailyLiveRequests: 100, perTaskRequests: 1001 }, { dailyLiveRequests: 100, perTaskRequests: 12, extra: 1 }]) expect(() => updateBudgetSettings(store, input)).toThrow();
  expect(readBudgetSettings(store)).toEqual({ dailyLiveRequests: 100, perTaskRequests: 12 });
  expect(updateBudgetSettings(store, { dailyLiveRequests: 100000, perTaskRequests: 1000 })).toEqual({ dailyLiveRequests: 100000, perTaskRequests: 1000 });
});
test('new tasks snapshot current per-task budget; old tasks and explicit test overrides retain their budget', () => {
  const { store } = setup(), bots = new BotService(store); const bot = bots.create({ name: 'Budget' }, 'budget-bot').bot;
  const tasks = new TaskService(store, bots, undefined, 5);
  updateBudgetSettings(store, { dailyLiveRequests: 100, perTaskRequests: 2 });
  const first = tasks.send(bot.botId, 'first', 'first'); expect(first.maxRequests).toBe(2);
  updateBudgetSettings(store, { dailyLiveRequests: 100, perTaskRequests: 4 });
  expect(tasks.send(bot.botId, 'next', 'next').maxRequests).toBe(4); expect(tasks.get(first.taskId).maxRequests).toBe(2);
  const runtime = new RequestBudget(store); runtime.reserve(first.taskId); runtime.reserve(first.taskId);
  expect(() => runtime.reserve(first.taskId)).toThrow('预算已用完');
  expect(new TaskService(store, bots, 1, 5).send(bot.botId, 'override', 'override').maxRequests).toBe(1);
});
test('model status reports configured budget, current-day usage and separate lifetime usage', async () => {
  const { store, dir } = setup(); const models = new ModelService(dir, store, new RequestBudget(store));
  call(store, 'historical', '2020-01-01T00:00:00.000Z'); call(store, 'today', new Date().toISOString());
  const status = await models.updateBudget({ dailyLiveRequests: 25, perTaskRequests: 7 });
  expect(status.budget).toEqual({ dailyLiveRequests: 25, perTaskRequests: 7 });
  expect(status.liveLimit).toBe(25); expect(status.liveUsed).toBe(1); expect(status.lifetimeLiveUsed).toBe(2);
  expect((await new ModelService(dir, store, new RequestBudget(store)).status()).budget).toEqual(status.budget);
  await expect(models.updateBudget({ dailyLiveRequests: 0, perTaskRequests: -1 })).rejects.toThrow();
  expect(store.liveCalls()).toBe(2);
});
test('ModelService.status resets today count across Shanghai midnight while preserving lifetime reservations', async () => {
  vi.setSystemTime(new Date('2026-10-13T15:59:59.000Z'));
  const { store, dir } = setup();
  store.put('task', 'run', { status: 'running', maxRequests: 12 });
  updateBudgetSettings(store, { dailyLiveRequests: 1, perTaskRequests: 12 });
  const budget = new RequestBudget(store);
  const models = new ModelService(dir, store, budget);

  budget.reserve('run', 'openai');
  expect(() => budget.reserve('run', 'openai')).toThrow('今日 1 次');
  const beforeMidnight = await models.status();
  expect(beforeMidnight.liveUsed).toBe(1);
  expect(beforeMidnight.lifetimeLiveUsed).toBe(1);
  expect(todayLiveCalls(store)).toBe(1);
  expect(store.liveCalls()).toBe(1);

  vi.setSystemTime(new Date('2026-10-13T16:00:00.000Z'));
  const afterMidnight = await models.status();
  expect(afterMidnight.liveUsed).toBe(0);
  expect(afterMidnight.lifetimeLiveUsed).toBe(1);
  expect(todayLiveCalls(store)).toBe(0);
  expect(store.liveCalls()).toBe(1);

  budget.reserve('run', 'openai');
  const afterNextReserve = await models.status();
  expect(afterNextReserve.liveUsed).toBe(1);
  expect(afterNextReserve.lifetimeLiveUsed).toBe(2);
  expect(todayLiveCalls(store)).toBe(1);
  expect(store.liveCalls()).toBe(2);
});
test('routine admission guard runs atomically and snapshots only current Bot routines with origin', () => {
  const { store } = setup(), bots = new BotService(store); const bot = bots.create({ name: 'Routine scope' }, 'scope-bot').bot;
  const tasks = new TaskService(store, bots, undefined, 5);
  store.put('bot-routine', 'legacy', { id: 'legacy', botId: bot.botId, name: 'Legacy', prompt: 'Prepare', intervalMinutes: 10, paused: true });
  store.put('bot-routine', 'deleted', { id: 'deleted', botId: bot.botId, name: 'Deleted', deleted: true });
  store.put('bot-routine', 'foreign', { id: 'foreign', botId: 'another-bot', name: 'Foreign' });
  const chatBefore = tasks.chat(bot.botId);
  const blocked = { guard: () => { throw new Error('revision changed'); }, origin: 'routine' as const };
  expect(() => tasks.send(bot.botId, 'Blocked', 'blocked', blocked)).toThrow('revision changed');
  expect(tasks.list()).toHaveLength(0); expect(tasks.chat(bot.botId)).toEqual(chatBefore);
  expect((store.db.prepare('SELECT count(*) AS n FROM outbox').get() as { n: number }).n).toBe(0);
  let guarded = 0;
  const admitted = tasks.send(bot.botId, 'Run', 'run', { guard: () => { guarded++; }, origin: 'routine' });
  expect(admitted.origin).toBe('routine');
  expect(admitted.routineContext).toEqual([{ id: 'legacy', name: 'Legacy', prompt: 'Prepare', revision: 1, schedule: { kind: 'interval', intervalMinutes: 10 }, paused: true }]);
  tasks.send(bot.botId, 'Run', 'run', { guard: () => { throw new Error('should not re-admit'); }, origin: 'routine' });
  expect(guarded).toBe(1); expect(tasks.list()).toHaveLength(1);
  store.put('bot-routine', 'legacy', { id: 'legacy', botId: bot.botId, name: 'Changed', prompt: 'Changed', intervalMinutes: 20, revision: 2, paused: false });
  expect(tasks.get(admitted.taskId).routineContext?.[0].name).toBe('Legacy');
});
