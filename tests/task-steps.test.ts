import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { TaskStep } from '../src/contracts/events.js';

let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-steps-'));
});

afterEach(async () => {
  await server?.close();
  await app?.close();
  if (dir) {
    await rm(dir, { recursive: true, force: true });
  }
});

test('faux tool calls are projected as ordered steps', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  server = await createHttpServer(app);
  const bot = app.bots.list()[0];

  const sent = app.tasks.send(bot.botId, '每天上午9点帮我准备会议', 'req-step-1');
  await app.waitForTask(sent.taskId);

  const steps = app.tasks.steps(sent.taskId);
  expect(steps).toHaveLength(1);
  expect(steps[0]).toMatchObject({
    taskId: sent.taskId,
    toolName: 'manage_routine',
    label: '管理计划',
    status: 'succeeded',
  });
  expect(steps[0].startedAt).toBeDefined();
  expect(steps[0].finishedAt).toBeDefined();

  const res = await server.inject({
    method: 'GET',
    url: `/api/tasks/${sent.taskId}/steps`,
  });
  expect(res.statusCode).toBe(200);
  const body = res.json() as { steps: TaskStep[] };
  expect(body.steps).toHaveLength(1);
  expect(body.steps[0].toolCallId).toBe(steps[0].toolCallId);
});

test('a failing tool is recorded as failed', async () => {
  app = await openApplication({
    dataDir: dir,
    delayMs: 1,
    testSimulation: true,
    testHooks: {
      onToolStart: () => {
        throw new Error('Simulated tool error');
      },
    },
  });
  server = await createHttpServer(app);
  const bot = app.bots.list()[0];

  const sent = app.tasks.send(bot.botId, '执行一些模拟任务', 'req-fail-step');
  await app.waitForTask(sent.taskId);

  const steps = app.tasks.steps(sent.taskId);
  expect(steps).toHaveLength(1);
  expect(steps[0]).toMatchObject({
    taskId: sent.taskId,
    toolName: 'simulate_work',
    label: '模拟处理',
    status: 'failed',
  });
  expect(steps[0].finishedAt).toBeDefined();
});

test('restart replay does not duplicate steps', async () => {
  let triggerCrash!: () => void;
  const toolStarted = new Promise<void>(resolve => {
    triggerCrash = resolve;
  });
  const app1 = await openApplication({
    dataDir: dir,
    delayMs: 100,
    testSimulation: true,
    testHooks: {
      onToolStart: () => {
        triggerCrash();
      },
    },
  });

  const bot1 = app1.bots.list()[0];
  const sent = app1.tasks.send(bot1.botId, '执行可恢复任务', 'req-restart-step');

  await toolStarted;
  await app1.close();

  // Reopen application in same directory
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  await app.waitForTask(sent.taskId);

  const steps = app.tasks.steps(sent.taskId);
  expect(steps).toHaveLength(1);
  expect(steps[0]).toMatchObject({
    taskId: sent.taskId,
    toolName: 'simulate_work',
    label: '模拟处理',
    status: 'succeeded',
  });
});
