import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { CHAT_PAGE } from '../src/contracts/domain.js';
import type { TaskStep } from '../src/contracts/events.js';

let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;
let botId: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-chat-steps-'));
  app = await openApplication({ dataDir: dir, testSimulation: true });
  server = await createHttpServer(app);
  botId = app.bots.list()[0].botId;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

function read(ids: string[], selected = botId) {
  const query = new URLSearchParams(ids.map(id => ['taskId', id]));
  return server.inject({ url: `/api/bots/${selected}/steps?${query}` });
}

function step(taskId: string, toolCallId = 'run', second = 0) {
  const value: TaskStep = {
    taskId, toolCallId, toolName: 'simulate_work', label: '合成步骤',
    startedAt: new Date(second * 1000).toISOString(), status: 'succeeded',
  };
  app.store.put('task-step', `${taskId}:${toolCallId}`, value);
  return value;
}

test('chat steps preserve the single-task timeline order without reading another conversation or orphan records', async () => {
  const other = app.bots.create({ name: '第二位助手', purpose: '合成验收' }, 'other').bot;
  const main = app.tasks.send(botId, '合成请求', 'main');
  app.tasks.finish(main.taskId, 'succeeded', '合成回复');
  step(main.taskId, 'later', 2);
  step(main.taskId, 'b');
  step(main.taskId, 'a');
  for (const [id, fields] of [
    ['other', { botId: other.botId }], ['group', { botId, groupId: 'g' }], ['no-steps', { botId }],
  ] as const) {
    app.store.put('task', id, { ...main, taskId: id, status: 'succeeded', ...fields });
    if (id !== 'no-steps') step(id);
  }
  step('missing');
  const url = `/api/tasks/${main.taskId}/steps`;
  const single = (await server.inject({ url })).json().steps as TaskStep[];
  step(`${main.taskId}:different`);
  const response = await read(['other', main.taskId, 'group', 'missing', 'no-steps', main.taskId]);
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ steps: single });
  expect(response.json().steps.map((entry: TaskStep) => entry.toolCallId)).toEqual(['a', 'b', 'later']);
  expect((await read(['other'], other.botId)).json().steps).toHaveLength(1);
  expect((await read(['no-steps'])).json()).toEqual({ steps: [] });
});

test('one page uses as many SQL statements as a single task and respects the requested id order', async () => {
  const ids = Array.from({ length: CHAT_PAGE }, (_, index) => 'task-' + index);
  const steps = ids.map(taskId => {
    app.store.put('task', taskId, { taskId, botId, status: 'succeeded' });
    return step(taskId);
  });
  await server.ready();
  const prepare = vi.spyOn(app.store.db, 'prepare');
  expect((await read([ids[0]])).json()).toEqual({ steps: [steps[0]] });
  const count = prepare.mock.calls.length;
  prepare.mockClear();
  expect((await read(ids)).json()).toEqual({ steps });
  expect(prepare).toHaveBeenCalledTimes(count);
});

test('empty, malformed or oversized requests fail and a missing assistant is rejected', async () => {
  for (const ids of [[], [''], ['a', ''], ['x'.repeat(161)], Array(CHAT_PAGE + 1).fill('a')]) {
    expect((await read(ids)).statusCode).toBe(400);
  }
  expect((await read(['t'], 'missing')).statusCode).toBe(404);
});

test('batch timelines have the same device pairing requirement as the chat', async () => {
  const lan = await createHttpServer(app, { dataDir: dir, bindHost: '0.0.0.0', allowedHosts: ['192.168.1.8'] });
  try {
    const response = await lan.inject({ url: `/api/bots/${botId}/steps?taskId=a`, headers: { host: '192.168.1.8:4317' } });
    expect(response.statusCode).toBe(401);
  } finally {
    await lan.close();
  }
});
