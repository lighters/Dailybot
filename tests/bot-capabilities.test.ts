import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { AppError } from '../src/contracts/domain.js';

let dir: string;
let app: Application;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-caps-'));
  app = await openApplication({ dataDir: dir, delayMs: 10, maxRequests: 12, testSimulation: true });
});

afterEach(async () => {
  await app?.close();
  if (dir) {
    await rm(dir, { recursive: true, force: true });
  }
});

test('default web capability is on for newly created bots', () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const mainCaps = app.capabilities.get(main.botId);
  expect(mainCaps.web).toBe(true);
  expect(mainCaps.revision).toBe(0);

  const custom = app.bots.create(
    { name: '研究助手', purpose: '做资料调研' },
    'req-create-spec'
  ).bot;
  const customCaps = app.capabilities.get(custom.botId);
  expect(customCaps.web).toBe(true);
  expect(customCaps.revision).toBe(0);
});

test('updating capability increments revision and rejects revision conflicts with 409', () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const updated = app.capabilities.update(main.botId, 0, { web: true });
  expect(updated.web).toBe(true);
  expect(updated.revision).toBe(1);

  const fetched = app.capabilities.get(main.botId);
  expect(fetched.web).toBe(true);
  expect(fetched.revision).toBe(1);

  // Conflicting revision throws AppError with status 409
  expect(() =>
    app.capabilities.update(main.botId, 0, { web: false })
  ).toThrow(AppError);

  try {
    app.capabilities.update(main.botId, 0, { web: false });
  } catch (err) {
    expect((err as AppError).statusCode).toBe(409);
  }
});

test('task freezes capability at creation time and ignores subsequent changes', () => {
  const main = app.bots.list().find(b => b.isMain)!;
  app.capabilities.update(main.botId, 0, { web: true });

  const task1 = app.tasks.send(main.botId, '任务一', 'req-t1');
  expect(task1.capabilities?.web).toBe(true);

  // Now disable web capability on the bot
  app.capabilities.update(main.botId, 1, { web: false });

  const task2 = app.tasks.send(main.botId, '任务二', 'req-t2');
  expect(task2.capabilities?.web).toBe(false);

  // Previous task's frozen capability remains true
  expect(app.tasks.get(task1.taskId).capabilities?.web).toBe(true);
});

test('delegated child task uses child bot own capability setting', () => {
  const main = app.bots.list().find(b => b.isMain)!;
  // Enable web on main assistant
  app.capabilities.update(main.botId, 0, { web: true });

  // The specialist's own switch is turned off, while the main assistant's stays on
  const specialist = app.bots.create(
    { name: '离线分析助手', purpose: '分析内部数据' },
    'req-spec-offline'
  ).bot;
  app.capabilities.update(specialist.botId, 0, { web: false });
  expect(app.capabilities.get(specialist.botId).web).toBe(false);

  const parentTask = app.tasks.send(
    main.botId,
    '交给离线分析助手分析数据',
    'req-parent-task'
  );
  expect(parentTask.capabilities?.web).toBe(true);

  const child = app.handoffs.admit(parentTask.taskId, {
    botId: specialist.botId,
    objective: '分析内部数据',
  });

  // Child task uses specialist's own setting (web: false), not parent's
  expect(child.capabilities?.web).toBe(false);
});

test('newly created bot does not inherit main assistant capabilities', () => {
  const main = app.bots.list().find(b => b.isMain)!;
  app.capabilities.update(main.botId, 0, { web: false });
  expect(app.capabilities.get(main.botId).web).toBe(false);

  const newBot = app.bots.create(
    { name: '新助手', purpose: '通用' },
    'req-new-bot'
  ).bot;
  expect(app.capabilities.get(newBot.botId).web).toBe(true);
});

test('HTTP GET and PATCH endpoints work for bot capabilities and status includes webSearch', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const server = await createHttpServer(app);
  try {
    const statusRes = await server.inject('/api/status');
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json<{ webSearch: { state: string } }>().webSearch.state).toBe('available');

    const getRes = await server.inject(`/api/bots/${main.botId}/capabilities`);
    expect(getRes.statusCode).toBe(200);
    const caps = getRes.json<{ web: boolean; revision: number }>();
    expect(caps.web).toBe(true);
    expect(caps.revision).toBe(0);

    const patchRes = await server.inject({
      method: 'PATCH',
      url: `/api/bots/${main.botId}/capabilities`,
      payload: { expectedRevision: 0, patch: { web: false } },
    });
    expect(patchRes.statusCode).toBe(200);
    const updated = patchRes.json<{ web: boolean; revision: number }>();
    expect(updated.web).toBe(false);
    expect(updated.revision).toBe(1);
  } finally {
    await server.close();
  }
});
