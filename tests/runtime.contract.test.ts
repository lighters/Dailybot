import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication } from '../src/app/bootstrap.js';
let dir: string; let app: Awaited<ReturnType<typeof openApplication>>;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'dailybot-runtime-')); });
afterEach(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }); });

test('repeated task admission and completed replay reuse one Pi conversation and response', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  const bot = app.bots.create({ name: '恢复助手' }, 'bot').bot;
  const t = app.tasks.send(bot.botId, '测试恢复', 'input');
  expect(app.tasks.send(bot.botId, '测试恢复', 'input').taskId).toBe(t.taskId);
  expect(() => app.tasks.send(bot.botId, '另一条', 'input')).toThrow(/冲突/);
  await app.waitForTask(t.taskId);
  const result = app.tasks.get(t.taskId);
  expect(result.status).toBe('succeeded');
  expect(result.conversationId).toBeTruthy();
  expect(result.response).toContain('模拟');
  const calls = app.metrics().modelRequests;
  await app.close();
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  await app.waitForTask(t.taskId);
  expect(app.tasks.get(t.taskId).conversationId).toBe(result.conversationId);
  expect(app.metrics().modelRequests).toBe(calls);
  expect(app.tasks.chat(bot.botId).filter((m: any) => m.role === 'assistant' && m.taskId)).toHaveLength(1);
});

test('retries after Pi conversation commit but before admission reuse persisted mapping', async () => {
  let once = true;
  app = await openApplication({
    dataDir: dir,
    delayMs: 5,
    testSimulation: true,
    testHooks: {
      afterConversation: () => {
        if (once) { once = false; throw new Error('simulated boundary interruption'); }
      },
    },
  });
  const bot = app.bots.create({ name: '恢复' }, 'bot').bot;
  const t = app.tasks.send(bot.botId, '继续原任务', 'input');
  await app.waitForTask(t.taskId);
  expect(app.tasks.get(t.taskId).status).toBe('succeeded');
  expect(await app.runtime.mappingCount()).toBe(1);
});

test('persisted budget reservations survive reopen and cannot exceed shared cap', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 5, maxRequests: 1, testSimulation: true });
  const bot = app.bots.create({ name: '预算' }, 'bot').bot;
  const t = app.tasks.send(bot.botId, '工具与最终回复需要两次模型请求', 'input');
  await app.waitForTask(t.taskId);
  expect(app.tasks.get(t.taskId).status).toBe('failed');
  expect(app.metrics().modelRequests).toBe(1);
  await app.close();
  app = await openApplication({ dataDir: dir, delayMs: 5, maxRequests: 1, testSimulation: true });
  expect(app.metrics().modelRequests).toBe(1);
  expect(app.tasks.get(t.taskId).status).toBe('failed');
});

test('parallel runs never exceed two simultaneous requests', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 20, testSimulation: true });
  const bot = app.bots.create({ name: '并行' }, 'bot').bot;
  const tasks = Array.from({ length: 5 }, (_, i) => app.tasks.send(bot.botId, `任务${i}`, `input${i}`));
  await Promise.all(tasks.map(t => app.waitForTask(t.taskId)));
  expect(tasks.map(t => app.tasks.get(t.taskId).status)).toEqual(Array(5).fill('succeeded'));
  expect(app.metrics().maxConcurrentRequests).toBeLessThanOrEqual(2);
});

test('a cancellation intent interrupted before Pi abort is repaired on restart', async () => {
  app = await openApplication({
    dataDir: dir,
    delayMs: 500,
    testSimulation: true,
    testHooks: { afterCancelIntent: () => { throw new Error('cancel boundary interrupt'); } },
  });
  const bot = app.bots.create({ name: '取消恢复' }, 'cancel-bot').bot;
  const t = app.tasks.send(bot.botId, '等待取消', 'cancel-input');
  await expect.poll(() => app.tasks.get(t.taskId).phase).toBe('模拟处理 · 可重启恢复');
  await expect(app.cancelTask(t.taskId)).rejects.toThrow('cancel boundary interrupt');
  expect(app.tasks.get(t.taskId).cancellationPending).toBe(true);
  const calls = app.metrics().modelRequests;
  await app.close();
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  expect(app.tasks.get(t.taskId).status).toBe('cancelled');
  expect(app.tasks.get(t.taskId).cancellationPending).toBe(false);
  expect(app.metrics().modelRequests).toBe(calls);
  expect(app.tasks.chat(bot.botId).filter((m: any) => m.taskId && m.role === 'assistant')).toHaveLength(0);
});

test('a second process owner cannot open the same runtime data directory', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  await expect(openApplication({ dataDir: dir, delayMs: 5, testSimulation: true })).rejects.toThrow('另一个宿主占用');
});
