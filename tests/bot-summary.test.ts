import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import {
  SummaryService,
  readContextSettings,
  updateContextSettings,
} from '../src/bots/summary.js';
import { RequestBudget } from '../src/runtime/budget.js';
import { openApplication } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { buildConversationInstructions, buildModelInput } from '../src/runtime/instructions.js';

describe('Bot rolling summary', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dailybot-summary-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('does not admit summary task when autoSummary is disabled by default', () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const { bot } = bots.create({ name: 'Bot', purpose: 'Testing' }, 'req-1');
    const tasks = new TaskService(store, bots, 10, 0);
    const summaries = new SummaryService(store, tasks, bots);

    expect(readContextSettings(store).autoSummary).toBe(false);

    // Seed 45 messages
    for (let i = 1; i <= 45; i++) {
      store.message(bot.botId, i % 2 === 1 ? 'user' : 'assistant', `Message ${i}`);
    }

    const task = summaries.maybeAdmit(bot.botId);
    expect(task).toBeUndefined();
  });

  it('admits summary task when enabled and messages > 40, admitting only once per throughSeq', () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const { bot } = bots.create({ name: 'Bot', purpose: 'Testing' }, 'req-1');
    const tasks = new TaskService(store, bots, 10, 0);
    const summaries = new SummaryService(store, tasks, bots);

    updateContextSettings(store, { autoSummary: true });
    expect(readContextSettings(store).autoSummary).toBe(true);

    // 40 messages total: threshold not exceeded
    const initialCount = store
      .chat(bot.botId)
      .filter(m => ['user', 'assistant'].includes(m.role)).length;
    for (let i = 1; i <= 40 - initialCount; i++) {
      store.message(bot.botId, i % 2 === 1 ? 'user' : 'assistant', `Message ${i}`);
    }
    expect(summaries.maybeAdmit(bot.botId)).toBeUndefined();

    // Next message: threshold exceeded (> 40)
    store.message(bot.botId, 'user', 'Message Next');
    const summaryTask = summaries.maybeAdmit(bot.botId);
    expect(summaryTask).toBeDefined();
    expect(summaryTask?.origin).toBe('summary');
    expect(summaryTask?.prompt).toContain('Message 1');
    expect(summaryTask?.prompt).toContain('Message Next');

    // Calling again with same throughSeq returns undefined (submitted only once)
    const secondCall = summaries.maybeAdmit(bot.botId);
    expect(secondCall).toBeUndefined();
  });

  it('freezes summary snapshot and shortens history to 10 on new task after success', () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const { bot } = bots.create({ name: 'Bot', purpose: 'Testing' }, 'req-1');
    const tasks = new TaskService(store, bots, 10, 0);
    const summaries = new SummaryService(store, tasks, bots);
    tasks.setSummaryService(summaries);

    updateContextSettings(store, { autoSummary: true });

    // Seed 42 messages
    for (let i = 1; i <= 42; i++) {
      store.message(bot.botId, i % 2 === 1 ? 'user' : 'assistant', `Msg ${i}`);
    }

    const lastSeededSeq = store.chat(bot.botId).at(-1)?.seq;
    const summaryTask = summaries.maybeAdmit(bot.botId)!;
    expect(summaryTask).toBeDefined();

    // Complete the summary task
    tasks.finish(summaryTask.taskId, 'succeeded', '前42条消息的总结：讨论了基础设置。');

    // Verify summary record
    const latest = summaries.getLatest(bot.botId);
    expect(latest).toBeDefined();
    expect(latest?.version).toBe(1);
    expect(latest?.throughSeq).toBe(lastSeededSeq);
    expect(latest?.content).toContain('前42条消息的总结');

    // Add 15 new messages after summary
    for (let i = 43; i <= 57; i++) {
      store.message(bot.botId, i % 2 === 1 ? 'user' : 'assistant', `Msg ${i}`);
    }

    // New task should snapshot the summary and only include the last 10 messages after throughSeq
    const newTask = tasks.send(bot.botId, 'What is next?', 'req-next');
    expect(newTask.summarySnapshot).toBeDefined();
    expect(newTask.summarySnapshot?.version).toBe(1);
    expect(newTask.summarySnapshot?.throughSeq).toBe(lastSeededSeq);
    expect(newTask.history.length).toBe(10);
    expect(newTask.history[0].content).toBe('Msg 48');
    expect(newTask.history[9].content).toBe('Msg 57');
  });

  it('summary task consumes budget and task failure does not create summary or break chat', () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const { bot } = bots.create({ name: 'Bot', purpose: 'Testing' }, 'req-1');
    const tasks = new TaskService(store, bots, 10, 0);
    const summaries = new SummaryService(store, tasks, bots);
    tasks.setSummaryService(summaries);

    updateContextSettings(store, { autoSummary: true });

    for (let i = 1; i <= 45; i++) {
      store.message(bot.botId, i % 2 === 1 ? 'user' : 'assistant', `Msg ${i}`);
    }

    const summaryTask = summaries.maybeAdmit(bot.botId)!;
    const budget = new RequestBudget(store);

    // Summary task can reserve budget
    const callId = budget.reserve(summaryTask.runId, 'faux');
    expect(callId).toBeDefined();
    expect(store.calls(summaryTask.runId)).toBe(1);

    // Simulate task failure
    tasks.finish(summaryTask.taskId, 'failed', undefined, '模型生成摘要失败');

    // No summary was written on failure
    expect(summaries.getLatest(bot.botId)).toBeUndefined();

    // Normal chat continues unaffected
    const chatTask = tasks.send(bot.botId, 'Hello after summary failure', 'req-chat');
    expect(chatTask.summarySnapshot).toBeUndefined();
    expect(chatTask.history.length).toBe(20);
  });

  it('keeps the summary in the background once and its disclaimer in the system instructions', () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const { bot } = bots.create({ name: 'Bot', purpose: 'Testing' }, 'req-1');
    const tasks = new TaskService(store, bots, 10, 0);

    const task = tasks.send(bot.botId, 'Hello', 'req-chat');
    task.summarySnapshot = {
      version: 2,
      content: '之前讨论了系统架构和实现细节。',
      throughSeq: 42,
    };

    const instructions = buildConversationInstructions({
      task,
      live: false,
      allowedCreate: true,
      allowedRoutine: true,
      allowedDelegate: true,
      hasSearchProvider: false,
      toolNames: [],
    });

    expect(instructions).toContain('summarySnapshot');
    expect(instructions).not.toContain(task.summarySnapshot.content);
    expect(buildModelInput(task).split(task.summarySnapshot.content)).toHaveLength(2);
    expect(instructions).toContain('摘要仅为对话回顾，事实以原文和资料为准。');
  });

  it('exposes autoSummary in models status and supports POST /api/models/context', async () => {
    const app = await openApplication({
      dataDir: tempDir,
      maxRequests: 10,
      testSimulation: true,
    });
    const server = await createHttpServer(app);

    // Default status: autoSummary is false
    const statusRes = await server.inject({
      method: 'GET',
      url: '/api/models',
    });
    expect(statusRes.statusCode).toBe(200);
    const statusData = JSON.parse(statusRes.body) as { autoSummary: boolean };
    expect(statusData.autoSummary).toBe(false);

    // Invalid input: autoSummary must be boolean
    const invalidRes = await server.inject({
      method: 'POST',
      url: '/api/models/context',
      payload: { autoSummary: 'yes' },
    });
    expect(invalidRes.statusCode).toBe(400);

    // Update autoSummary: true
    const updateRes = await server.inject({
      method: 'POST',
      url: '/api/models/context',
      payload: { autoSummary: true },
    });
    expect(updateRes.statusCode).toBe(200);
    const updatedData = JSON.parse(updateRes.body) as { autoSummary: boolean };
    expect(updatedData.autoSummary).toBe(true);

    expect(readContextSettings(app.store).autoSummary).toBe(true);

    await server.close();
    await app.close();
  });

  it('runs summary task end-to-end through dispatcher with faux adapter', async () => {
    const app = await openApplication({
      dataDir: tempDir,
      maxRequests: 10,
      delayMs: 0,
      testSimulation: true,
    });

    updateContextSettings(app.store, { autoSummary: true });
    const { bot } = app.bots.create({ name: 'Bot', purpose: 'Testing' }, 'req-create');

    for (let i = 1; i <= 45; i++) {
      app.store.message(bot.botId, i % 2 === 1 ? 'user' : 'assistant', `Msg ${i}`);
    }

    const summaryTask = app.summaries.maybeAdmit(bot.botId);
    expect(summaryTask).toBeDefined();

    const settled = await app.waitForTask(summaryTask!.taskId);
    expect(settled.status).toBe('succeeded');
    expect(settled.response).toContain('模拟对话摘要');

    const latest = app.summaries.getLatest(bot.botId);
    expect(latest).toBeDefined();
    expect(latest?.version).toBe(1);
    expect(latest?.content).toContain('模拟对话摘要');

    await app.close();
  });
});
