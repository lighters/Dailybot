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

test('chat batches related records in message order, including delegation, retries, missing rows and command ties', async () => {
  const bot = app.bots.list()[0];
  const at = '2026-10-21T08:00:00.000Z';
  function task(id: string, patch: Partial<TaskRecord> = {}) {
    app.store.put('task', id, {
      taskId: id, runId: id, botId: bot.botId, revision: 1, botSnapshot: bot, prompt: id, history: [],
      status: 'succeeded', phase: '完成', response: '已完成', maxRequests: 3, delayMs: 1, createdAt: at, updatedAt: at,
      ...patch,
    } satisfies TaskRecord);
  }
  task('second');
  task('first', { simulationRetryTaskId: 'retry' });
  task('retry', { status: 'failed' });
  task('last-child', { parentTaskId: 'second' });
  task('z-child', { parentTaskId: 'first' });
  task('a-child', { parentTaskId: 'first' });
  task('unrelated', { parentTaskId: 'elsewhere' });
  for (const taskId of ['first', 'missing', 'second']) {
    app.store.message(bot.botId, 'user', '请求', taskId);
    app.store.message(bot.botId, 'assistant', '回复', taskId);
  }
  for (const [id, taskId] of [['c', 'last-child'], ['b', 'first'], ['a', 'first'], ['d', 'unrelated']]) {
    app.computer.commands.insertOnce({
      id, taskId, runId: taskId, botId: bot.botId, origin: 'chat', command: 'test', cwd: '/', reason: '合成记录',
      status: 'denied', output: '', outputTruncated: false, createdAt: at, updatedAt: at,
    });
  }
  const server = await createHttpServer(app);
  try {
    await server.ready();
    const queries = vi.spyOn(app.store.db, 'prepare');
    const read = async () => {
      queries.mockClear();
      const response = await server.inject(`/api/bots/${bot.botId}/chat`);
      expect(response.statusCode).toBe(200);
      return { body: response.json(), count: queries.mock.calls.length };
    };
    const { body, count } = await read();
    expect(body.tasks.map((t: TaskRecord) => t.taskId)).toEqual(['first', 'second', 'retry']);
    expect(body.delegatedTasks.map((t: TaskRecord) => t.taskId)).toEqual(['z-child', 'a-child', 'last-child']);
    expect(body.commands.map((run: { id: string }) => run.id)).toEqual(['b', 'a', 'c']);
    for (let i = 0; i < 50; i++) {
      task(`more-${i}`);
      app.store.message(bot.botId, 'user', '请求', `more-${i}`);
    }
    const longer = await read();
    expect(longer.body.tasks).toHaveLength(53);
    expect(longer.count).toBe(count);
    app.store.remove('task', 'retry');
    expect((await server.inject(`/api/bots/${bot.botId}/chat`)).statusCode).toBe(404);
  } finally {
    await server.close();
  }
});

test('group chat batches the page while still rejecting a missing message task', async () => {
  const host = app.bots.list()[0];
  const member = app.bots.create({ name: '助手' }, 'member').bot;
  const group = app.groups.create({ memberBotIds: [member.botId], requestId: 'group' });
  const server = await createHttpServer(app);
  const url = `/api/groups/${group.groupId}/chat`;
  try {
    for (const taskId of ['z', 'a', 'b']) {
      app.store.put('task', taskId, { taskId, botId: host.botId, groupId: group.groupId, origin: 'group', status: 'succeeded' });
      app.store.message(`group:${group.groupId}`, 'assistant', '回复', taskId);
    }
    const reads = vi.spyOn(app.tasks, 'get');
    const response = await server.inject(url);
    expect(response.statusCode).toBe(200);
    expect(response.json().tasks.map((t: TaskRecord) => t.taskId)).toEqual(['z', 'a', 'b']);
    expect(reads).not.toHaveBeenCalled();
    app.store.remove('task', 'a');
    expect((await server.inject(url)).statusCode).toBe(404);
  } finally {
    await server.close();
  }
});

test('startup repairs missing versions in creation order without replaying indexed results or loading every task', async () => {
  const bot = app.bots.list()[0];
  const task = app.tasks.send(bot.botId, '先前保存的结果', 'existing');
  app.tasks.finish(task.taskId, 'succeeded', '# 原稿');
  const original = app.tasks.get(task.taskId);
  const kept = app.deliverables.setSaved(original, false);
  const second = { ...original, taskId: 'second', runId: 'second', createdAt: '2026-10-22T00:00:00Z', revisionOf: kept.id };
  const third = { ...second, taskId: 'third', runId: 'third', createdAt: '2026-10-23T00:00:00Z', revisionOf: 'dlv:second' };
  app.store.put('task', third.taskId, third);
  app.store.put('task', second.taskId, second);
  app.store.put('task', 'failed', { ...original, taskId: 'failed', status: 'failed' });
  app.store.put('task', 'recalled', { ...original, taskId: 'recalled', messageRecalledAt: original.updatedAt });
  await app.close();
  const all = vi.spyOn(ProductStore.prototype, 'list');
  app = await openApplication({ dataDir: dir, testSimulation: true });
  expect(app.deliverables.forTask(task.taskId)).toEqual(kept);
  expect(app.deliverables.forTask(second.taskId)).toMatchObject({ rootId: kept.id, version: 2 });
  expect(app.deliverables.forTask(third.taskId)).toMatchObject({ rootId: kept.id, previousId: 'dlv:second', version: 3 });
  expect(app.deliverables.list().map(result => result.taskId).sort()).toEqual(['second', 'third']);
  expect(all).not.toHaveBeenCalledWith('task');
});
