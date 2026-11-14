import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { WorkspaceService, type BotRoutine } from '../src/bots/workspace.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';

type Fixture = {
  dir: string; store?: ProductStore; workspace?: WorkspaceService; app?: Application; server?: Awaited<ReturnType<typeof createHttpServer>>;
};
const fixtures: Fixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.server?.close(); await f.app?.close(); f.workspace?.close(); f.store?.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

const AT = new Date(Date.now() + 60_000).toISOString();

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-routine-source-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const workspace = new WorkspaceService(store, tasks, bots);
  workspace.close();
  fixtures.push({ dir, store, workspace });
  const bot = bots.create({ name: '会议助手', purpose: '整理晨报' }, 'bot').bot;
  const note = { id: 'note-1', botId: bot.botId, title: '合成记录', content: '帮助页周一上线，林宁负责', createdAt: '2026-10-18T00:00:00Z', revision: 1 };
  store.put('bot-library', note.id, note);
  const source = tasks.send(bot.botId, '生成完整项目晨报', 'source');
  tasks.finish(source.taskId, 'succeeded', '# 项目晨报\n\n- 帮助页周一上线（林宁）');
  return { store, bots, tasks, workspace, bot, note, source: tasks.get(source.taskId) };
}

function bind(f: ReturnType<typeof setup>, materials: 'snapshot' | 'latest') {
  return f.workspace.createRoutine(f.bot.botId, {
    name: '项目晨报', prompt: '按上一版的格式重新生成完整项目晨报', schedule: { kind: 'once', at: AT },
    requestId: `routine-${materials}`, source: { taskId: f.source.taskId, materials, title: '项目晨报' },
  });
}

function drift(f: ReturnType<typeof setup>) {
  // Later chat and material edits must not change what the plan means.
  f.store.put('bot-library', f.note.id, { ...f.note, content: '导出按钮报错，周岚负责（修订）', revision: 2 });
  for (let i = 0; i < 30; i++) f.store.message(f.bot.botId, i % 2 ? 'assistant' : 'user', `无关消息 ${i}`);
  f.store.put('bot-summary-latest', f.bot.botId, { version: 3, content: '后来的摘要', throughSeq: 10 });
}

test('a plan bound to a result runs on that result and its frozen material, not on later chat', () => {
  const f = setup();
  const routine = bind(f, 'snapshot');
  expect(routine.source).toEqual({ taskId: f.source.taskId, materials: 'snapshot', title: '项目晨报' });
  drift(f);
  f.workspace.tick(Date.parse(AT) + 1);
  const run = f.tasks.list(f.bot.botId).find(t => t.origin === 'routine')!;
  expect(run.history).toEqual([]);
  expect(run.summarySnapshot).toBeUndefined();
  expect(run.sourceContext).toEqual({
    taskId: f.source.taskId, prompt: '生成完整项目晨报', response: '# 项目晨报\n\n- 帮助页周一上线（林宁）',
    createdAt: f.source.createdAt, materials: 'snapshot',
  });
  expect(run.libraryContext).toEqual(f.source.libraryContext);
  expect(run.libraryContext?.[0]).toMatchObject({ revision: 1, content: '帮助页周一上线，林宁负责' });
  expect(run.librarySnapshot).toEqual(f.source.librarySnapshot);
});

test('a plan that reads the latest material keeps the result binding but takes the current library', () => {
  const f = setup();
  bind(f, 'latest');
  drift(f);
  f.workspace.tick(Date.parse(AT) + 1);
  const run = f.tasks.list(f.bot.botId).find(t => t.origin === 'routine')!;
  expect(run.history).toEqual([]);
  expect(run.sourceContext?.materials).toBe('latest');
  expect(run.libraryContext?.[0]).toMatchObject({ revision: 2, content: '导出按钮报错，周岚负责（修订）' });
});

test('binding rejects results that do not exist, belong to another Bot, or did not succeed', () => {
  const f = setup();
  const other = f.bots.create({ name: '别的助手', purpose: '测试' }, 'other').bot;
  const failed = f.tasks.send(f.bot.botId, '失败的任务', 'failed');
  f.tasks.finish(failed.taskId, 'failed', undefined, '出错');
  const create = (taskId: string, botId = f.bot.botId) => f.workspace.createRoutine(botId, {
    name: '计划', prompt: '做事', schedule: { kind: 'once', at: AT }, requestId: `r-${taskId}-${botId}`,
    source: { taskId, materials: 'snapshot', title: '成果' },
  });
  expect(() => create('missing')).toThrow('来源成果不存在');
  expect(() => create(f.source.taskId, other.botId)).toThrow('来源成果不存在');
  expect(() => create(failed.taskId)).toThrow('来源成果不存在');
});

test('a plan whose source result disappeared pauses with a reason instead of running on nothing', () => {
  const f = setup();
  const routine = bind(f, 'snapshot');
  f.store.remove('task', f.source.taskId);
  f.workspace.tick(Date.parse(AT) + 1);
  expect(f.tasks.list(f.bot.botId).filter(t => t.origin === 'routine')).toHaveLength(0);
  const saved = f.store.get<BotRoutine>('bot-routine', routine.id)!;
  expect(saved.paused).toBe(true);
  expect(saved.lastError).toContain('来源成果不存在');
});

test('POST /api/bots/:id/routines accepts a source and the details list shows it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-routine-source-http-'));
  const app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const server = await createHttpServer(app);
  fixtures.push({ dir, app, server });
  const bot = app.bots.create({ name: '会议助手', purpose: '整理晨报' }, 'bot').bot;
  const source = app.tasks.send(bot.botId, '生成晨报', 'source');
  app.tasks.finish(source.taskId, 'succeeded', '# 晨报');
  const created = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/routines`, payload: {
    name: '项目晨报', prompt: '重新生成晨报', schedule: { kind: 'once', at: AT }, requestId: 'http-1',
    source: { taskId: source.taskId, materials: 'latest', title: '晨报' },
  } });
  expect(created.statusCode).toBe(201);
  expect(created.json().source).toEqual({ taskId: source.taskId, materials: 'latest', title: '晨报' });
  const details = await server.inject({ method: 'GET', url: `/api/bots/${bot.botId}/details` });
  expect(details.json().routines[0].source).toEqual({ taskId: source.taskId, materials: 'latest', title: '晨报' });
  const plain = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/routines`, payload: {
    name: '普通计划', prompt: '做事', schedule: { kind: 'once', at: AT }, requestId: 'http-plain',
  } });
  expect(plain.json().source).toBeUndefined();
  const bound = await server.inject({ method: 'PATCH', url: `/api/bots/${bot.botId}/routines/${plain.json().id}`, payload: {
    expectedRevision: 1, patch: { source: { taskId: source.taskId, materials: 'snapshot', title: '晨报' } },
  } });
  expect(bound.statusCode).toBe(200);
  expect(bound.json().source).toEqual({ taskId: source.taskId, materials: 'snapshot', title: '晨报' });
  const unbound = await server.inject({ method: 'PATCH', url: `/api/bots/${bot.botId}/routines/${plain.json().id}`, payload: {
    expectedRevision: 2, patch: { source: null },
  } });
  expect(unbound.statusCode).toBe(200);
  expect(unbound.json().source).toBeUndefined();
  expect(unbound.json().revision).toBe(3);
  const bad = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/routines`, payload: {
    name: '坏计划', prompt: '做事', schedule: { kind: 'once', at: AT }, requestId: 'http-2',
    source: { taskId: source.taskId, materials: 'sometimes', title: '晨报' },
  } });
  expect(bad.statusCode).toBe(400);
});

test('the model is told to rework the bound result and which material it is reading', async () => {
  const { buildConversationInstructions } = await import('../src/runtime/instructions.js');
  const f = setup();
  bind(f, 'snapshot');
  f.workspace.tick(Date.parse(AT) + 1);
  const run = f.tasks.list(f.bot.botId).find(t => t.origin === 'routine')!;
  const text = buildConversationInstructions({
    task: run, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: [],
  });
  expect(text).toContain('sourceContext 是本轮所基于的上一版成果');
  expect(text).toContain('当时冻结的快照');
  expect(text).not.toContain('当前对话历史摘要');
});

test('an unbound plan runs on the chat again', () => {
  const f = setup();
  const routine = bind(f, 'snapshot');
  const released = f.workspace.updateRoutine(f.bot.botId, routine.id, { source: null }, routine.revision);
  expect(released.source).toBeUndefined();
  expect(f.store.get<BotRoutine>('bot-routine', routine.id)?.source).toBeUndefined();
  f.store.message(f.bot.botId, 'user', '后来的聊天');
  f.workspace.tick(Date.parse(AT) + 1);
  const run = f.tasks.list(f.bot.botId).find(t => t.origin === 'routine')!;
  expect(run.sourceContext).toBeUndefined();
  expect(run.history.some(m => m.content === '后来的聊天')).toBe(true);
});
