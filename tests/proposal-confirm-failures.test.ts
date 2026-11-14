import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';

// A card whose action can never apply must say why; one waiting on an archived assistant stays pending.
let dir: string | undefined;
let app: Application | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function setup() {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-confirm-fail-'));
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
  const bot = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'bot').bot;
  const task = app.tasks.send(bot.botId, '把周会计划改到周三', 'confirm-fail');
  const card = (args: Record<string, unknown>) => app!.proposals.create({
    runId: task.runId, taskId: task.taskId, botId: bot.botId, tool: 'manage_routine', args,
    instruction: '把周会计划改到周三', summary: '修改计划「周会」',
  });
  return { app, bot, card };
}

test('确认时计划已不存在：卡片变为失败并写明原因，再确认也不会成功', async () => {
  const { app, card } = await setup();
  const proposal = card({ action: 'update', name: '周会', routineId: 'missing-routine', expectedRevision: 1 });
  const failed = app.proposals.confirm(proposal.proposalId, 'c1');
  expect(failed).toMatchObject({ status: 'failed', error: '计划不存在' });
  expect(() => app.proposals.confirm(proposal.proposalId, 'c2')).toThrow('这张卡已失败，不能再确认');
});

test('确认时截止日期已过：卡片变为失败', async () => {
  const { app, card } = await setup();
  const proposal = card({
    action: 'create', name: '周会', prompt: '准备周会', until: '2020-01-01',
    schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [3], times: ['09:00'] },
  });
  expect(app.proposals.confirm(proposal.proposalId, 'c1')).toMatchObject({ status: 'failed', error: '截止日期不能早于今天' });
});

test('助手已归档时卡片保持待确认，恢复后可以确认', async () => {
  const { app, bot, card } = await setup();
  const proposal = card({
    action: 'create', name: '周会', prompt: '准备周会',
    schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [3], times: ['09:00'] },
  });
  app.bots.finishArchive(bot.botId);
  expect(() => app.proposals.confirm(proposal.proposalId, 'c1')).toThrow('请先恢复归档 Bot');
  expect(app.proposals.get(proposal.proposalId).status).toBe('pending');
  app.bots.restore(bot.botId);
  expect(app.proposals.confirm(proposal.proposalId, 'c2').status).toBe('confirmed');
});

test('记忆已满时“记住”卡片保持待确认，删掉一条后可以确认', async () => {
  const { app, bot } = await setup();
  const { MEMORY_MAX_ENTRIES } = await import('../src/contracts/memory.js');
  for (let i = 0; i < MEMORY_MAX_ENTRIES; i++) app.memory.add(bot.botId, { content: `记忆 ${i}`, requestId: `full-${i}` });
  const task = app.tasks.send(bot.botId, '记住我周一开周会', 'remember-full');
  const card = app.proposals.create({
    runId: task.runId, taskId: task.taskId, botId: bot.botId, tool: 'remember', args: { content: '周一开周会' },
    instruction: '记住我周一开周会', summary: '记住：周一开周会',
  });
  expect(() => app.proposals.confirm(card.proposalId, 'c1')).toThrow('最多保留');
  expect(app.proposals.get(card.proposalId).status).toBe('pending');
  app.memory.remove(bot.botId, app.memory.list(bot.botId)[0].id);
  expect(app.proposals.confirm(card.proposalId, 'c2').status).toBe('confirmed');
});
