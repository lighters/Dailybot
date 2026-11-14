import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { ProductStore } from '../src/storage/product-store.js';
import type { TaskRecord } from '../src/contracts/domain.js';
import { RequestBudget } from '../src/runtime/budget.js';

let app: Application;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-queries-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

test('dispatcher tick only reads active tasks', async () => {
  const bot = app.bots.list()[0];

  // Seed 50 succeeded tasks
  for (let i = 1; i <= 50; i++) {
    const taskId = `completed-${i}`;
    const task: TaskRecord = {
      taskId,
      runId: taskId,
      botId: bot.botId,
      revision: 1,
      prompt: `已完成 ${i}`,
      botSnapshot: bot,
      history: [],
      status: 'succeeded',
      phase: '已完成',
      maxRequests: 3,
      delayMs: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    app.tasks['store'].put('task', taskId, task);
  }

  // Seed 1 queued task
  const queuedId = 'active-queued';
  const queuedTask: TaskRecord = {
    taskId: queuedId,
    runId: queuedId,
    botId: bot.botId,
    revision: 1,
    prompt: '待执行任务',
    botSnapshot: bot,
    history: [],
    status: 'queued',
    phase: '等待执行',
    maxRequests: 3,
    delayMs: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  app.tasks['store'].put('task', queuedId, queuedTask);

  const listSpy = vi.spyOn(ProductStore.prototype, 'list');

  // Verify active() only returns the active task
  const active = app.tasks.active();
  expect(active.map(t => t.taskId)).toEqual([queuedId]);

  // Dispatcher tick should not call list('task')
  app.dispatcher.tick();
  expect(listSpy).not.toHaveBeenCalledWith('task');
});

test('budget family uses children index', () => {
  const store = app.tasks['store'] as ProductStore;
  const bot = app.bots.list()[0];
  const now = new Date().toISOString();

  // Create parent task with maxRequests = 3
  const parentId = 'parent-1';
  const parentTask: TaskRecord = {
    taskId: parentId,
    runId: parentId,
    botId: bot.botId,
    revision: 1,
    prompt: '主任务',
    botSnapshot: bot,
    history: [],
    status: 'running',
    phase: '执行中',
    maxRequests: 3,
    delayMs: 1,
    createdAt: now,
    updatedAt: now,
  };
  store.put('task', parentId, parentTask);

  // Create 2 child tasks
  const child1Id = 'child-1';
  const child1Task: TaskRecord = {
    taskId: child1Id,
    runId: child1Id,
    botId: bot.botId,
    parentTaskId: parentId,
    revision: 1,
    prompt: '子任务 1',
    botSnapshot: bot,
    history: [],
    status: 'running',
    phase: '执行中',
    maxRequests: 3,
    delayMs: 1,
    createdAt: now,
    updatedAt: now,
  };
  store.put('task', child1Id, child1Task);

  const child2Id = 'child-2';
  const child2Task: TaskRecord = {
    taskId: child2Id,
    runId: child2Id,
    botId: bot.botId,
    parentTaskId: parentId,
    revision: 1,
    prompt: '子任务 2',
    botSnapshot: bot,
    history: [],
    status: 'running',
    phase: '执行中',
    maxRequests: 3,
    delayMs: 1,
    createdAt: now,
    updatedAt: now,
  };
  store.put('task', child2Id, child2Task);

  // Seed 100 unrelated tasks
  for (let i = 1; i <= 100; i++) {
    const id = `unrelated-${i}`;
    store.put('task', id, {
      taskId: id,
      runId: id,
      botId: bot.botId,
      revision: 1,
      prompt: `无关 ${i}`,
      botSnapshot: bot,
      history: [],
      status: 'succeeded',
      phase: '完成',
      maxRequests: 3,
      delayMs: 1,
      createdAt: now,
      updatedAt: now,
    });
  }

  // Record 1 call for parent, 1 call for child1, 1 call for child2
  const insertCall = store.db.prepare(
    'INSERT INTO calls(id,run_id,status,usage,created_at,provider) VALUES(?,?,?,?,?,?)'
  );
  insertCall.run('c1', parentId, 'settled', null, now, 'faux');
  insertCall.run('c2', child1Id, 'settled', null, now, 'faux');

  const budget = new RequestBudget(store);
  const listSpy = vi.spyOn(store, 'list');

  // Two of three used: the last request is kept for the main assistant's summary.
  expect(() => budget.reserve(child2Id)).toThrow('只剩主助手回复所需的一次');
  expect(typeof budget.reserve(parentId)).toBe('string');
  expect(listSpy).not.toHaveBeenCalledWith('task');
});

test('chat endpoint pages messages and reports hasMore', async () => {
  const bot = app.bots.list()[0];
  const store = app.tasks['store'] as ProductStore;
  const initial = store.chat(bot.botId).length;

  // Seed so total is exactly 250 messages
  for (let i = initial + 1; i <= 250; i++) {
    store.message(bot.botId, 'user', `消息 ${i}`, `t-${i}`);
  }

  const server = await createHttpServer(app);

  // Default limit 200
  const res1 = await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/chat` });
  expect(res1.statusCode).toBe(200);
  const body1 = JSON.parse(res1.body);
  expect(body1.messages).toHaveLength(200);
  expect(body1.hasMore).toBe(true);
  expect(body1.messages[0].seq).toBeLessThan(body1.messages[199].seq);
  expect(body1.messages[199].content).toBe('消息 250');

  // Limit 1000 returns all 250
  const res2 = await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/chat?limit=1000` });
  expect(res2.statusCode).toBe(200);
  const body2 = JSON.parse(res2.body);
  expect(body2.messages).toHaveLength(250);
  expect(body2.hasMore).toBe(false);

  await server.close();
});
