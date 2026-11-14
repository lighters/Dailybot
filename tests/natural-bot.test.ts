import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
let dir: string; let app: Application;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-natural-'));
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
});
afterEach(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });

test('main assistant uses a durable tool to create the requested bot and publishes its real identity', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const task = app.tasks.send(main.botId, '创建一个会议助手，负责准备会议和整理纪要', 'natural-create');
  await app.waitForTask(task.taskId);
  const result = app.tasks.get(task.taskId);
  expect(result.status).toBe('succeeded'); expect(result.createdBotId).toBeTruthy();
  const bot = app.bots.get(result.createdBotId!);
  expect(bot.name).toBe('会议助手'); expect(bot.purpose).toBe('准备会议和整理纪要');
  expect(result.response).toContain('会议助手'); expect(result.conversationId).toBeTruthy();
  expect(app.tasks.send(main.botId, task.prompt, 'natural-create').taskId).toBe(task.taskId);
  await app.close();
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  expect(app.tasks.get(task.taskId).createdBotId).toBe(bot.botId);
  expect(app.bots.list().filter(b => b.name === '会议助手')).toHaveLength(1);
  const followup = app.tasks.send(bot.botId, '先帮我列一下会前准备清单', 'new-chat');
  await app.waitForTask(followup.taskId);
  expect(app.tasks.chat(bot.botId).filter(m => m.role === 'user').map(m => m.content)).toEqual(['先帮我列一下会前准备清单']);
});

test.each(['不要创建会议助手', '如何创建一个会议助手？', '我可能需要一个会议助手', '帮我润色这句话：“创建一个会议助手，负责整理纪要”', '创建一个会议助手会收费吗？',
  '创建一个会议助手需要什么条件', '创建一个会议助手，但先不要实际创建，只给方案'])(
  'discussions and quoted creation instructions do not create a bot: %s', async prompt => {
    const main = app.bots.list().find(b => b.isMain)!;
    const task = app.tasks.send(main.botId, prompt, 'discussion'); await app.waitForTask(task.taskId);
    expect(app.bots.list()).toHaveLength(1); expect(app.tasks.get(task.taskId).createdBotId).toBeUndefined();
  },
);

test('a specialist cannot create another bot and task cancellation cannot create later', async () => {
  const specialist = app.bots.create({ name: '小会' }, 'specialist').bot;
  const task = app.tasks.send(specialist.botId, '创建一个研究助手，负责整理资料', 'specialist-create');
  await app.waitForTask(task.taskId); expect(app.bots.list()).toHaveLength(2);
  expect(app.tasks.get(task.taskId).createdBotId).toBeUndefined();
  const main = app.bots.list().find(b => b.isMain)!;
  const cancelled = app.tasks.send(main.botId, '创建一个资料助手，负责整理文档', 'cancel-create');
  await app.cancelTask(cancelled.taskId); expect(app.bots.list()).toHaveLength(2);
});
