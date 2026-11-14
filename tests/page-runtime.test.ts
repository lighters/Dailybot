import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import type { Deliverable } from '../src/contracts/deliverable.js';
import { PageService } from '../src/tasks/pages.js';
import { visibleToolNames } from '../src/tools/registry.js';
import { buildConversationInstructions, buildModelInput } from '../src/runtime/instructions.js';
import { AppError } from '../src/contracts/domain.js';

let dir: string;
let app: Application | undefined;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'dailybot-page-runtime-')); });
afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

test('explicit short document uses the real Pi tool round and keeps the final chat reply short', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const bot = app.bots.create({ name: '作者' }, 'author').bot;
  const task = app.tasks.send(bot.botId, '请写一份项目报告，正文只需一句：本周进展正常。', 'short');
  await app.waitForTask(task.taskId);
  const page = app.store.get<Deliverable>('deliverable', `dlv:${task.taskId}`);
  expect(page?.page?.simulated).toBe(true);
  expect(page?.page?.content).toContain('本周进展正常');
  expect(page?.page?.content.length).toBeLessThan(500);
  expect(app.tasks.get(task.taskId).response).toContain('已保存');
  expect(app.tasks.get(task.taskId).response?.length).toBeLessThan(160);
  expect(app.store.calls(task.runId)).toBe(2);
  expect(app.tasks.steps(task.taskId).some(step => step.toolName === 'publish_page')).toBe(true);
});

test('read references answer without publishing and revise creates a new immutable version', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const bot = app.bots.create({ name: '作者' }, 'author').bot;
  const first = app.tasks.send(bot.botId, '请写一份项目报告', 'first');
  await app.waitForTask(first.taskId);
  const pages = new PageService(app.store);
  const original = pages.read(`dlv:${first.taskId}`);
  const reference = { id: original.deliverable.id, version: 1 };
  const reader = app.tasks.send(bot.botId, '请阅读这份文档', 'read', { pageReference: reference });
  await app.waitForTask(reader.taskId);
  expect(app.store.get<Deliverable>('deliverable', `dlv:${reader.taskId}`)?.page).toBeUndefined();
  expect(buildModelInput(app.tasks.get(reader.taskId))).toContain(original.content.replaceAll('\n', '\\n'));
  const revision = app.tasks.send(bot.botId, '请修改文档，补充风险清单', 'revise', { pageReference: reference });
  await app.waitForTask(revision.taskId);
  const revised = pages.read(`dlv:${revision.taskId}`);
  expect(revised.deliverable).toMatchObject({ rootId: original.deliverable.id, version: 2, previousId: reference.id });
  expect(revised.content).toContain('风险清单');
  expect(revised.content).toContain(original.content);
  expect(pages.read(reference.id).content).toBe(original.content);
  const task = app.tasks.get(reader.taskId);
  const instructions = buildConversationInstructions({
    task, live: false, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: ['publish_page'],
  });
  expect(instructions).toContain('action=read');
  expect(instructions).toContain('不能调用 publish_page');
});

test('publish tool visibility cannot expand routine, mail, retry or summary authority', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const bot = app.bots.create({ name: '作者' }, 'author').bot;
  const task = app.tasks.send(bot.botId, '普通聊天', 'visibility');
  await app.waitForTask(task.taskId);
  const visible = (overrides: Partial<typeof task>) => visibleToolNames(
    { ...task, ...overrides }, { live: false, searchAvailable: false }, ['publish_page']
  ).has('publish_page');
  expect(visible({ origin: 'chat' })).toBe(true);
  expect(visible({ origin: 'group' })).toBe(true);
  expect(visible({ origin: 'delegation' })).toBe(true);
  for (const origin of ['routine', 'reply', 'summary'] as const) expect(visible({ origin })).toBe(false);
  expect(visible({ simulationRetryOf: 'old' })).toBe(false);
  expect(visible({ mailSnapshot: { mailbox: 'INBOX', mails: [], omitted: 0, unscanned: 0 } })).toBe(false);
});

test('publish hooks surround the product commit before the tool returns', async () => {
  const observed: string[] = [];
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true, testHooks: {
    beforePagePublished: async taskId => {
      expect(app!.store.get('deliverable', `dlv:${taskId}`)).toBeUndefined();
      observed.push('before');
    },
    afterPagePublished: async taskId => {
      expect(new PageService(app!.store).read(`dlv:${taskId}`).content).toContain('模拟');
      expect(app!.tasks.get(taskId).response).toBeUndefined();
      observed.push('after');
    },
  } });
  const bot = app.bots.create({ name: '作者' }, 'author').bot;
  const task = app.tasks.send(bot.botId, '请写一份项目报告', 'hooks');
  await app.waitForTask(task.taskId);
  expect(observed).toEqual(['before', 'after']);
});

test('a long ordinary chat reply is not an explicit Page', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const bot = app.bots.create({ name: '作者' }, 'author').bot;
  const task = app.tasks.send(bot.botId, `聊聊这些想法：${'保持普通聊天，不创建文档。'.repeat(50)}`, 'chat');
  await app.waitForTask(task.taskId);
  expect(app.tasks.get(task.taskId).response!.length).toBeGreaterThan(500);
  expect(app.store.get<Deliverable>('deliverable', `dlv:${task.taskId}`)?.page).toBeUndefined();
});

test.each([
  [new AppError('当前文档版本已变化', 409), '当前文档版本已变化'],
  [new Error('/private/secret internal stack'), '文档发布暂时不可用'],
])('publish boundary reports readable refusal without leaking internals: %s', async (error, expected) => {
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true, testHooks: {
    beforePagePublished: () => { throw error; },
  } });
  const bot = app.bots.create({ name: '作者' }, 'author').bot;
  const task = app.tasks.send(bot.botId, '请写一份项目报告', 'refusal');
  await app.waitForTask(task.taskId);
  const response = app.tasks.get(task.taskId).response;
  expect(response).toContain(expected);
  expect(response).not.toContain('/private');
  expect(response).not.toContain('已保存');
});

test('an interrupted tool receipt after commit does not claim the Page was not saved', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true, testHooks: {
    afterPagePublished: () => { throw new Error('receipt interrupted'); },
  } });
  const bot = app.bots.create({ name: '作者' }, 'author').bot;
  const task = app.tasks.send(bot.botId, '请写一份项目报告', 'receipt');
  await app.waitForTask(task.taskId);
  expect(new PageService(app.store).read(`dlv:${task.taskId}`).content).toContain('模拟');
  expect(app.tasks.get(task.taskId).response).toContain('实际保存状态');
  expect(app.tasks.get(task.taskId).response).not.toMatch(/未保存|没有保存|保存失败/u);
});

test('published content survives final model failure and identical replay does not create another Page', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 1, maxRequests: 1, testSimulation: true });
  const bot = app.bots.create({ name: '作者' }, 'author').bot;
  const prompt = '请写一份项目报告';
  const task = app.tasks.send(bot.botId, prompt, 'failure');
  await app.waitForTask(task.taskId);
  expect(app.tasks.get(task.taskId).status).toBe('failed');
  const pages = new PageService(app.store);
  const page = pages.read(`dlv:${task.taskId}`);
  expect(page.content).toContain('模拟');
  const args = { instruction: prompt, title: page.deliverable.title, content: page.content };
  expect(pages.publish(task.taskId, args)).toEqual(page.deliverable);
  expect(() => pages.publish(task.taskId, { ...args, content: '另一份正文' })).toThrow('冲突');
  expect(app.store.listWhere<Deliverable>('deliverable', { botId: bot.botId })).toHaveLength(1);
});
