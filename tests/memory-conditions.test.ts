import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { MemoryService } from '../src/bots/memory.js';
import { MEMORY_WHEN_MAX } from '../src/contracts/memory.js';
import { AppError } from '../src/contracts/domain.js';
import { buildConversationInstructions, buildModelInput } from '../src/runtime/instructions.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { ApiError } from '../web/src/api';
import { saveMemoryRevision } from '../web/src/MemoryEditor';
import { MemorySection } from '../web/src/MemorySection';

// R4-01: a memory can say when it applies ("写周报时"); without one it is always used, as before.
let dir: string;
let store: ProductStore | undefined;
let app: Application | undefined;
afterEach(async () => {
  store?.close();
  store = undefined;
  await app?.close();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function setup() {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-memory-when-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const bot = bots.create({ name: '周报助手', purpose: '写周报' }, 'bot').bot;
  return { bots, bot, memory: new MemoryService(store, bots), tasks: new TaskService(store, bots, 10, 0) };
}

test('一条记忆可以写明什么时候用，修改时可以改或清空，任务提交时连同条件一起冻结', () => {
  const { bot, memory, tasks } = setup();
  const always = memory.add(bot.botId, { content: '称呼我小周', requestId: 'm1' });
  const weekly = memory.add(bot.botId, { content: '周报用三段式', when: '写周报时', requestId: 'm2' });
  expect(always.when).toBeUndefined();
  expect(weekly.when).toBe('写周报时');
  const task = tasks.send(bot.botId, '写本周周报', 't1');
  expect(task.memoryContext).toEqual([
    { id: always.id, content: '称呼我小周', revision: 1 },
    { id: weekly.id, content: '周报用三段式', revision: 1, when: '写周报时' },
  ]);
  expect(buildModelInput(task)).toContain('"when":"写周报时"');
  const changed = memory.update(bot.botId, weekly.id, 1, '周报用三段式', '写周报或月报时');
  expect(changed).toMatchObject({ revision: 2, when: '写周报或月报时' });
  const cleared = memory.update(bot.botId, weekly.id, 2, '周报用三段式', '');
  expect(cleared.when).toBeUndefined();
  expect(memory.update(bot.botId, always.id, 1, '称呼我小周').when).toBeUndefined();
  expect(tasks.get(task.taskId).memoryContext?.[1].when).toBe('写周报时');
  expect(() => memory.add(bot.botId, { content: 'x', when: '长'.repeat(MEMORY_WHEN_MAX + 1), requestId: 'm3' }))
    .toThrow(AppError);
});

test('模型被告知带条件的记忆只在本轮请求符合时使用，没有条件的照常使用', () => {
  const { bots, bot, memory, tasks } = setup();
  memory.add(bot.botId, { content: '周报用三段式', when: '写周报时', requestId: 'm1' });
  const task = tasks.send(bot.botId, '帮我改一下这封邮件', 't1');
  const text = buildConversationInstructions({
    live: true, allowedCreate: true, allowedRoutine: true, allowedDelegate: true, task, toolNames: [],
  });
  expect(text).toContain('带 when 的记忆只在本轮请求符合 when 描述的情况时使用');
  const other = bots.create({ name: '别的助手', purpose: '闲聊' }, 'other').bot;
  memory.add(other.botId, { content: '称呼我小周', requestId: 'm2' });
  const plain = tasks.send(other.botId, '你好', 't2');
  expect(buildConversationInstructions({
    live: true, allowedCreate: true, allowedRoutine: true, allowedDelegate: true, task: plain, toolNames: [],
  })).not.toContain('带 when 的记忆');
});

test('通过接口添加和修改条件；记忆列表写出“写周报时”', async () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-memory-when-http-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  const bot = app.bots.create({ name: '周报助手', purpose: '写周报' }, 'bot').bot;
  const server = await createHttpServer(app);
  try {
    const added = await server.inject({
      method: 'POST', url: `/api/bots/${bot.botId}/memories`,
      payload: { content: '周报用三段式', when: '写周报时', requestId: 'r1' },
    });
    expect(added.statusCode).toBe(201);
    const id = added.json().id as string;
    const patched = await server.inject({
      method: 'PATCH', url: `/api/bots/${bot.botId}/memories/${id}`,
      payload: { expectedRevision: 1, content: '周报用三段式', when: '' },
    });
    expect(patched.json()).toMatchObject({ revision: 2 });
    expect(patched.json().when).toBeUndefined();
  } finally {
    await server.close();
  }
  const html = renderToStaticMarkup(createElement(MemorySection, {
    memories: [{ id: 'a', botId: bot.botId, content: '周报用三段式', when: '写周报时', revision: 1, createdAt: '', updatedAt: '' }],
    disabled: false, onAdd: async () => true, onEdit: async () => true, onDelete: async () => true,
  }));
  expect(html).toContain('写周报时');
});

test('交给专业助手的任务也带着它自己记忆的使用条件', () => {
  const { bot, memory, tasks } = setup();
  memory.add(bot.botId, { content: '周报用英文', when: '写周报时', requestId: 'm1' });
  const task = tasks.send(bot.botId, '整理会议纪要', 't-delegated');
  const delegated = { ...task, origin: 'delegation' as const, parentTaskId: 'parent' };
  const text = buildConversationInstructions({
    live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, task: delegated, toolNames: [],
  });
  expect(text).toContain('memoryContext 是用户确认过的长期记忆');
  expect(text).toContain('带 when 的记忆只在本轮请求符合 when 描述的情况时使用');
});

test.each([
  { status: 409, readable: true, result: 'conflict' },
  { status: 409, readable: false, result: 'conflict-unread' },
  { status: 200, readable: false, result: true },
])('记忆写入返回 $status 且重读可用为 $readable 时，保留对应保存结果', async ({ status, readable, result }) => {
  const confirmedAtRead: boolean[] = [];
  const busy: boolean[] = [];
  const outcome = await saveMemoryRevision(
    async () => { if (status === 409) throw new ApiError('记忆已更新', status); },
    async confirmed => {
      confirmedAtRead.push(confirmed);
      return readable;
    },
    value => busy.push(value),
  );
  expect(outcome).toBe(result);
  expect(confirmedAtRead).toEqual([status === 200]);
  expect(busy).toEqual([true, false]);
});
