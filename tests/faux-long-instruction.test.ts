import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { INSTRUCTION_LIMITS, clippedInstruction, instructionBound } from '../src/bots/action-guard.js';

// #67 review: like the hand-off, the simulated create and routine tools quote the user's message as their
// instruction; a message over the tool's limit must not silently fall back to the generic reply.
const BACKGROUND = '背景：这个项目每周一上线一次，负责人是小李，资料在共享盘里，日期以周会为准。'.repeat(16);

let dir: string;
let app: Application;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-faux-long-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
});
afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

test('模拟模式下超过指令上限的长消息仍能新建助手', async () => {
  const main = app.bots.list().find(bot => bot.isMain)!;
  const prompt = `创建一个会议助手，负责准备会议和整理纪要。${BACKGROUND}`;
  expect(Array.from(prompt).length).toBeGreaterThan(INSTRUCTION_LIMITS.maxLength);
  const task = app.tasks.send(main.botId, prompt, 'long-create');
  await app.waitForTask(task.taskId);
  const done = app.tasks.get(task.taskId);
  expect(done.status).toBe('succeeded');
  expect(done.createdBotId).toBeTruthy();
});

test('模拟模式下超过指令上限的长消息仍能新建计划', async () => {
  const bot = app.bots.create({ name: '晨会' }, 'long-routine-bot').bot;
  const prompt = `每天早上9点帮我准备会议资料。${BACKGROUND}`;
  expect(Array.from(prompt).length).toBeGreaterThan(INSTRUCTION_LIMITS.maxLength);
  const task = app.tasks.send(bot.botId, prompt, 'long-routine');
  await app.waitForTask(task.taskId);
  expect(app.tasks.get(task.taskId).status).toBe('succeeded');
  expect(app.workspace.details(bot.botId).routines).toHaveLength(1);
});

test('截断点落在组合字符中间时退一个字，仍判为摘自本轮消息', () => {
  // "e" + U+0301 normalises to "é"; a cut between them would no longer be a substring of the normalised message.
  const prompt = `${'让'.repeat(INSTRUCTION_LIMITS.maxLength - 1)}é${BACKGROUND}`;
  const clip = clippedInstruction(prompt, prompt);
  expect(Array.from(clip).length).toBeLessThanOrEqual(INSTRUCTION_LIMITS.maxLength);
  expect(instructionBound(prompt, clip)).toBe(true);
  expect(clippedInstruction(prompt, '短指令')).toBe('短指令');
});
