import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication } from '../src/app/bootstrap.js';

let dir: string; let app: Awaited<ReturnType<typeof openApplication>>;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'dailybot-bots-')); });
afterEach(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }); });

test('creates from name or purpose without any model calls; retries reuse identity', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  const a = app.bots.create({ name: '小会' }, 'create-1');
  expect(a.bot.purpose).toBeTruthy();
  expect(app.bots.create({ name: '小会' }, 'create-1').bot.botId).toBe(a.bot.botId);
  expect(app.bots.create({ name: '小会' }, 'create-2').bot.botId).not.toBe(a.bot.botId);
  expect(app.bots.create({ purpose: '整理会议资料' }, 'create-3').bot.name).toBe('新 Bot');
  expect(app.metrics().modelRequests).toBe(0);
  expect(() => app.bots.create({}, 'empty')).toThrow();
  expect(() => app.bots.create({ name: '另一个' }, 'create-1')).toThrow(/冲突/);
});

test('bot chat and task context stay isolated, and persist across reopen', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  const a = app.bots.create({ name: '小会', purpose: '会议准备' }, 'a').bot;
  const b = app.bots.create({ name: '小研', purpose: '项目研究' }, 'b').bot;
  const first = app.tasks.send(a.botId, '私有线索 ALPHA', 'msg-a');
  await app.waitForTask(first.taskId);
  const second = app.tasks.send(b.botId, '你好', 'msg-b');
  await app.waitForTask(second.taskId);
  expect(app.tasks.chat(b.botId).map((m: any) => m.content).join(' ')).not.toContain('ALPHA');
  expect(app.tasks.chat(a.botId).filter((m: any) => m.role === 'assistant').at(-1)!.content).toContain('小会');
  await app.close();
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  expect(app.bots.get(a.botId).purpose).toBe('会议准备');
  expect(app.tasks.chat(a.botId).filter((m: any) => m.role === 'user')).toHaveLength(1);
  expect(app.tasks.chat(b.botId).filter((m: any) => m.role === 'user')).toHaveLength(1);
});

test('edits are versioned; hiding is presentation; duplication excludes history', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  const bot = app.bots.create({ name: '助理', purpose: '原职责' }, 'a').bot;
  const task = app.tasks.send(bot.botId, '第一个任务', 'task');
  const next = app.bots.update(bot.botId, 1, { purpose: '新职责', hidden: true });
  expect(next.profileVersion).toBe(2);
  expect(next.status).toBe('active');
  expect(() => app.bots.update(bot.botId, 1, { name: '旧版本' })).toThrow(/版本/);
  await app.waitForTask(task.taskId);
  expect(app.tasks.get(task.taskId).botSnapshot.purpose).toBe('原职责');
  const copy = app.bots.duplicate(bot.botId, 'copy');
  expect(copy.bot.purpose).toBe('新职责');
  expect(app.tasks.chat(copy.bot.botId).filter((m: any) => m.role === 'user')).toHaveLength(0);
  expect(app.bots.duplicate(bot.botId, 'copy').bot.botId).toBe(copy.bot.botId);
});

test('archives cancel pending work, restore does not start work, main assistant remains active', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 20, testSimulation: true });
  const bot = app.bots.create({ name: '临时' }, 'a').bot;
  const task = app.tasks.send(bot.botId, '处理中', 'work');
  await app.archiveBot(bot.botId);
  expect(app.bots.get(bot.botId).status).toBe('archived');
  expect(app.tasks.get(task.taskId).status).toBe('cancelled');
  expect(() => app.tasks.send(bot.botId, '拒绝任务', 'reject')).toThrow(/归档/);
  app.bots.restore(bot.botId);
  expect(app.bots.get(bot.botId).status).toBe('active');
  await expect(app.archiveBot(app.bots.list().find((b: any) => b.isMain)!.botId)).rejects.toThrow(/主助手/);
});

test('a new bot starts with an empty chat; the welcome introduces it, not a stored greeting', async () => {
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  const bot = app.bots.create({ name: '周报助手', purpose: '汇总本周进展' }, 'empty-chat').bot;
  expect(app.tasks.chat(bot.botId)).toEqual([]);
  const task = app.tasks.send(bot.botId, '你好', 'empty-chat-1');
  expect(task.history).toEqual([]);
});
