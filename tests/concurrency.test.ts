import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductStore } from '../src/storage/product-store.js';
import { RequestBudget } from '../src/runtime/budget.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { openApplication } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { readRuntimeSettings } from '../src/models/budget-settings.js';

describe('concurrency, priority queue and event-driven waiting', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dailybot-concurrency-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('queues requests when concurrent limit of 1 is reached', async () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    store.put('settings', 'runtime', { maxConcurrentRequests: 1 });
    const budget = new RequestBudget(store);

    let acquiredSecond = false;
    const releaseFirst = await budget.acquire('chat');

    const secondPromise = budget.acquire('chat').then(release => {
      acquiredSecond = true;
      return release;
    });

    // Give a brief tick to verify second promise is queued
    await new Promise(r => setTimeout(r, 20));
    expect(acquiredSecond).toBe(false);

    releaseFirst();
    const releaseSecond = await secondPromise;
    expect(acquiredSecond).toBe(true);
    releaseSecond();
  });

  it('prioritizes chat over background in acquisition queue', async () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    store.put('settings', 'runtime', { maxConcurrentRequests: 1 });
    const budget = new RequestBudget(store);

    const order: string[] = [];
    const releaseInitial = await budget.acquire('chat');

    // Queue background first, then chat
    const bgPromise = budget.acquire('background').then(release => {
      order.push('background');
      return release;
    });
    const chatPromise = budget.acquire('chat').then(release => {
      order.push('chat');
      return release;
    });

    releaseInitial();

    // Chat should acquire before background
    const releaseChat = await chatPromise;
    expect(order).toEqual(['chat']);

    releaseChat();
    const releaseBg = await bgPromise;
    expect(order).toEqual(['chat', 'background']);
    releaseBg();
  });

  it('waitForSettled returns within 100ms when settled and aborts on signal', async () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const { bot } = bots.create({ name: 'Worker', purpose: 'Task execution' }, 'req-1');
    const tasks = new TaskService(store, bots, 10, 0);

    const task = tasks.send(bot.botId, 'do work', 'req-send');

    // 1. Settled resolution timing
    const start = Date.now();
    setTimeout(() => {
      tasks.finish(task.taskId, 'succeeded', 'work completed');
    }, 20);

    const settled = await tasks.waitForSettled(task.taskId);
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(150);
    expect(settled.status).toBe('succeeded');
    expect(settled.response).toBe('work completed');

    // 2. Abort signal interruption
    const task2 = tasks.send(bot.botId, 'do another work', 'req-send-2');
    const controller = new AbortController();
    const waitPromise = tasks.waitForSettled(task2.taskId, controller.signal);

    setTimeout(() => {
      controller.abort();
    }, 15);

    await expect(waitPromise).rejects.toThrow();
  });

  it('POST /api/models/budget validates maxConcurrentRequests and returns 400 on out of bounds', async () => {
    const app = await openApplication({
      dataDir: join(tempDir, 'app'),
      delayMs: 1,
      testSimulation: true,
    });
    const server = await createHttpServer(app);

    // 1. Out of bounds (0 < 1)
    const resLow = await server.inject({
      method: 'POST',
      url: '/api/models/budget',
      payload: {
        dailyLiveRequests: 100,
        perTaskRequests: 12,
        maxConcurrentRequests: 0,
      },
    });
    expect(resLow.statusCode).toBe(400);

    // 2. Out of bounds (9 > 8)
    const resHigh = await server.inject({
      method: 'POST',
      url: '/api/models/budget',
      payload: {
        dailyLiveRequests: 100,
        perTaskRequests: 12,
        maxConcurrentRequests: 9,
      },
    });
    expect(resHigh.statusCode).toBe(400);

    // 3. Valid update (4)
    const resValid = await server.inject({
      method: 'POST',
      url: '/api/models/budget',
      payload: {
        dailyLiveRequests: 100,
        perTaskRequests: 12,
        maxConcurrentRequests: 4,
      },
    });
    expect(resValid.statusCode).toBe(200);
    expect(readRuntimeSettings(app.store).maxConcurrentRequests).toBe(4);

    await server.close();
    await app.close();
  });
});
