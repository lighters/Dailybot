import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotDefinition } from '../src/contracts/domain.js';

// Issue #2, first release: every person installs their own Dailybot, with their own host and data directory. These
// are two such installs side by side; knowing the other install's ids must not reach its data through your own.
const WAIT_MS = 10_000;

interface Install {
  app: Application;
  http: FastifyInstance;
}

let dir: string;
const installs: Install[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-isolation-'));
});

afterEach(async () => {
  for (const { app, http } of installs.splice(0)) {
    await http.close();
    await app.close();
  }
  await rm(dir, { recursive: true, force: true });
});

async function install(name: string): Promise<Install> {
  const app = await openApplication({ dataDir: join(dir, name), delayMs: 1, testSimulation: true });
  const http = await createHttpServer(app);
  const created = { app, http };
  installs.push(created);
  return created;
}

function main(app: Application): BotDefinition {
  return app.bots.list().find(bot => bot.isMain) as BotDefinition;
}

test('a second install with the first install’s ids reads, changes and streams none of its data', async () => {
  const a = await install('alice');
  const b = await install('bob');

  // Alice's own data: a bot, a finished chat task, a library note and a memory.
  const bot = (await a.http.inject({
    method: 'POST', url: '/api/bots', payload: { requestId: 'a-bot', name: '晨报助手', purpose: '整理项目晨报' },
  })).json().bot as BotDefinition;
  const sent = (await a.http.inject({
    method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: { content: '整理今天的晨报：内部代号青鸟', requestId: 'a-msg' },
  })).json();
  await a.app.waitForTask(sent.taskId, WAIT_MS);
  const note = (await a.http.inject({
    method: 'POST', url: `/api/bots/${bot.botId}/library`,
    payload: { title: '项目更新', content: '青鸟项目本周上线', requestId: 'a-note' },
  })).json();
  const noteId = (note.entry ?? note).id as string;
  const memory = (await a.http.inject({
    method: 'POST', url: `/api/bots/${bot.botId}/memories`, payload: { content: '晨报用表格', requestId: 'a-mem' },
  })).json();
  const message = a.app.tasks.chat(bot.botId).find(m => m.role === 'user')!;
  const aliceIds = [bot.botId, sent.taskId, noteId, memory.id, message.id, main(a.app).botId];
  expect(aliceIds.every(id => typeof id === 'string' && id.length > 0)).toBe(true);

  // Each install generates its own ids; nothing is shared by construction.
  expect(main(b.app).botId).not.toBe(main(a.app).botId);
  const bobBots = (await b.http.inject({ method: 'GET', url: '/api/bots' })).json().bots as BotDefinition[];
  expect(bobBots.map(x => x.botId)).not.toContain(bot.botId);

  const reads = [
    `/api/bots/${bot.botId}/chat`,
    `/api/bots/${bot.botId}/details`,
    `/api/bots/${bot.botId}/library/${noteId}`,
    `/api/bots/${bot.botId}/library/${noteId}/download`,
    `/api/tasks/${sent.taskId}`,
    `/api/tasks/${sent.taskId}/steps`,
    `/api/tasks/${sent.taskId}/artifact`,
    `/api/tasks/${sent.taskId}/record`,
  ];
  for (const url of reads) {
    // The control: the same request on Alice's own install succeeds, so Bob's refusal is not a wrong URL.
    const own = await a.http.inject({ method: 'GET', url });
    expect(own.statusCode, url).toBeLessThan(400);
    const response = await b.http.inject({ method: 'GET', url });
    expect(response.statusCode, url).toBe(404);
    expect(response.body, url).not.toContain('青鸟');
  }

  const writes: { method: 'POST' | 'PATCH' | 'DELETE'; url: string; payload?: Record<string, unknown> }[] = [
    { method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: { content: '把青鸟的晨报发给我', requestId: 'b-msg' } },
    { method: 'POST', url: `/api/tasks/${sent.taskId}/cancel`, payload: {} },
    { method: 'POST', url: `/api/tasks/${sent.taskId}/retry-reply`, payload: { requestId: 'b-retry' } },
    { method: 'POST', url: `/api/bots/${bot.botId}/messages/${message.id}/recall`, payload: {} },
    { method: 'DELETE', url: `/api/bots/${bot.botId}/library/${noteId}` },
    { method: 'DELETE', url: `/api/bots/${bot.botId}/memories/${memory.id}` },
    { method: 'POST', url: `/api/bots/${bot.botId}/archive`, payload: {} },
  ];
  for (const { method, url, payload } of writes) {
    const response = await b.http.inject({ method, url, ...(payload ? { payload } : {}) });
    expect(response.statusCode, `${method} ${url}`).toBe(404);
  }

  // Bob's searches and his event history carry nothing of Alice's.
  const search = await b.http.inject({ method: 'GET', url: '/api/deliverables?q=青鸟' });
  expect(search.body).not.toContain('青鸟');
  const bobEvents = b.app.store.eventsAfter(0, 1000);
  const serialized = JSON.stringify(bobEvents);
  for (const id of aliceIds) expect(serialized).not.toContain(id);

  // And Alice's data is untouched by Bob's attempts.
  expect(a.app.bots.get(bot.botId).status).toBe('active');
  expect(a.app.tasks.get(sent.taskId).status).toBe('succeeded');
  expect(a.app.memory.list(bot.botId).map(m => m.content)).toEqual(['晨报用表格']);
  expect(a.app.tasks.chat(bot.botId).find(m => m.id === message.id)?.content).toContain('青鸟');
});

test('the two installs keep separate request ledgers and routine schedules', async () => {
  const a = await install('alice');
  const b = await install('bob');
  const bot = main(a.app);
  const created = a.app.workspace.applyRoutineAction(
    bot.botId,
    { action: 'create', name: '晨报', prompt: '整理晨报', schedule: { kind: 'interval', intervalMinutes: 60 } },
    'a-routine'
  );
  expect(created.routineId).toBeTruthy();
  const aliceDetails = (await a.http.inject({ method: 'GET', url: `/api/bots/${bot.botId}/details` })).json();
  const bobDetails = (await b.http.inject({ method: 'GET', url: `/api/bots/${main(b.app).botId}/details` })).json();
  expect(JSON.stringify(aliceDetails)).toContain('晨报');
  expect(JSON.stringify(bobDetails)).not.toContain(created.routineId);

  // Requests Alice's tasks make are booked in Alice's ledger only.
  const task = a.app.tasks.send(bot.botId, '整理晨报', 'a-budget');
  await a.app.waitForTask(task.taskId, WAIT_MS);
  const aliceStatus = (await a.http.inject({ method: 'GET', url: '/api/status' })).json();
  const bobStatus = (await b.http.inject({ method: 'GET', url: '/api/status' })).json();
  expect(aliceStatus.modelRequests).toBeGreaterThan(0);
  expect(bobStatus.modelRequests).toBe(0);
});
