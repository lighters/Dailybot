import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { SHARED_MEMORY_MAX_ENTRIES } from '../src/contracts/memory.js';
import { settingsSectionFromHash } from '../web/src/settings-hash';
import { MemorySection } from '../web/src/MemorySection';
import { MemorySettings } from '../web/src/MemorySettings';

// R4-01 (shared memory, step 1): facts about the user every assistant should know (称呼、所在城市、写作偏好) are
// kept once, in Settings → 记忆, instead of being repeated per assistant. Only the user writes them; each task freezes
// the ones that exist when it is submitted, like an assistant's own memories.
let dir: string;
let app: Application | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-shared-memory-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function open(): Promise<Application> {
  app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 60_000 });
  return app;
}

test('the user adds, edits and deletes a shared memory; edits need the current revision; the list has a cap', async () => {
  const application = await open();
  const saved = application.memory.addShared({ content: '我在上海工作', requestId: 's1' });
  expect(application.memory.addShared({ content: '我在上海工作', requestId: 's1' })).toEqual(saved);
  expect(saved).toMatchObject({ content: '我在上海工作', revision: 1 });
  expect(saved).not.toHaveProperty('botId');
  const edited = application.memory.updateShared(saved.id, 1, '我在上海工作，周末不处理工作', '');
  expect(edited).toMatchObject({ revision: 2, content: '我在上海工作，周末不处理工作' });
  expect(() => application.memory.updateShared(saved.id, 1, '旧版本改动')).toThrow('记忆已更新');
  const conditional = application.memory.addShared({ content: '用表格', when: '写周报时', requestId: 's2' });
  expect(application.memory.listShared().map(m => [m.content, m.when])).toEqual([
    ['我在上海工作，周末不处理工作', undefined],
    ['用表格', '写周报时'],
  ]);
  application.memory.removeShared(conditional.id);
  expect(() => application.memory.removeShared(conditional.id)).toThrow('记忆不存在');
  for (let i = application.memory.listShared().length; i < SHARED_MEMORY_MAX_ENTRIES; i++) {
    application.memory.addShared({ content: `事实 ${i}`, requestId: `fill-${i}` });
  }
  expect(() => application.memory.addShared({ content: '再多一条', requestId: 'over' })).toThrow(`${SHARED_MEMORY_MAX_ENTRIES} 条`);
});

test('every assistant task freezes the shared memories first, marked shared; later edits leave submitted tasks alone', async () => {
  const application = await open();
  const main = application.bots.list().find(bot => bot.isMain);
  expect(main).toBeDefined();
  const weekly = application.bots.create({ name: '周报助手', purpose: '整理周报' }, 'w').bot;
  const shared = application.memory.addShared({ content: '称呼我小林', requestId: 's1' });
  const own = application.memory.add(weekly.botId, { content: '周报先写结论', requestId: 'o1' });

  const task = application.tasks.send(weekly.botId, '出本周周报', 'k1');
  expect(task.memoryContext).toEqual([
    { id: shared.id, content: '称呼我小林', revision: 1, shared: true },
    { id: own.id, content: '周报先写结论', revision: 1 },
  ]);
  expect(application.tasks.send(main?.botId ?? '', '你好', 'k2').memoryContext).toEqual([
    { id: shared.id, content: '称呼我小林', revision: 1, shared: true },
  ]);

  application.memory.updateShared(shared.id, 1, '称呼我林老师');
  expect(application.tasks.get(task.taskId).memoryContext?.[0].content).toBe('称呼我小林');
  expect(application.tasks.send(weekly.botId, '再出一份', 'k3').memoryContext?.[0]).toMatchObject({
    content: '称呼我林老师', revision: 2, shared: true,
  });

  // A hand-off child gets the shared memories and its own assistant's, never the main assistant's.
  const parent = application.tasks.send(main?.botId ?? '', '让「周报助手」负责：出本周周报', 'k4');
  const child = application.handoffs.admit(parent.taskId, { botId: weekly.botId, objective: '出本周周报' });
  expect(child.memoryContext?.map(m => [m.content, m.shared ?? false])).toEqual([
    ['称呼我林老师', true],
    ['周报先写结论', false],
  ]);
});

test('an assistant does not propose remembering a fact every assistant already keeps', async () => {
  const application = await open();
  const bot = application.bots.create({ name: '周报助手', purpose: '整理周报' }, 'w').bot;
  application.memory.addShared({ content: '我在上海工作', requestId: 's1' });
  const task = application.tasks.send(bot.botId, '我在上海工作，帮我查下周天气', 'k1');
  expect(application.proposals.proposeMemory(task.taskId, { content: '我在上海工作', instruction: '我在上海工作' }))
    .toMatchObject({ rejected: true, reason: '这条内容已经记住或正在等你确认' });
});

test('over HTTP the shared memories are listed, added, edited and deleted; an assistant id sent along is dropped', async () => {
  const application = await open();
  const server = await createHttpServer(application);
  try {
    const add = await server.inject({ method: 'POST', url: '/api/memories', payload: { content: '我在上海', requestId: 'h1' } });
    expect(add.statusCode).toBe(201);
    const id = add.json().id;
    const extra = await server.inject({
      method: 'POST', url: '/api/memories', payload: { content: '我在上海', requestId: 'h2', botId: 'x' },
    });
    expect(extra.statusCode).toBe(201);
    expect(extra.json()).not.toHaveProperty('botId');
    await server.inject({ method: 'DELETE', url: `/api/memories/${extra.json().id}` });
    const patch = await server.inject({
      method: 'PATCH', url: `/api/memories/${id}`, payload: { expectedRevision: 1, content: '我在上海浦东', when: '查天气时' },
    });
    expect(patch.json()).toMatchObject({ revision: 2, when: '查天气时' });
    expect((await server.inject({ method: 'GET', url: '/api/memories' })).json().memories).toHaveLength(1);
    expect((await server.inject({ method: 'DELETE', url: `/api/memories/${id}` })).statusCode).toBe(200);
    expect((await server.inject({ method: 'GET', url: '/api/memories' })).json().memories).toEqual([]);
  } finally {
    await server.close();
  }
});

test('Settings has a 记忆 section that opens from its hash; it and each assistant say where the other kind lives', () => {
  expect(settingsSectionFromHash('#settings/memory')).toBe('memory');
  const settings = renderToStaticMarkup(createElement(MemorySettings));
  expect(settings).toContain('所有助手都会用到');
  expect(settings).toContain('开着联网的助手读网页、搜索时也带着它们');
  const own = renderToStaticMarkup(createElement(MemorySection, {
    memories: [], disabled: false,
    onAdd: async () => true, onEdit: async () => true, onDelete: async () => true,
  }));
  expect(own).toContain('设置 → 记忆');
});
