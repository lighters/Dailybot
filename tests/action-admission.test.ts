import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { decideAction } from '../src/bots/action-guard.js';

let dir: string;
let app: Application;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-admission-'));
  app = await openApplication({ dataDir: dir, delayMs: 10, maxRequests: 12, testSimulation: true });
});

afterEach(async () => {
  await app?.close();
  if (dir) {
    await rm(dir, { recursive: true, force: true });
  }
});

test('explicit bot creation runs directly without creating a proposal', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const prompt = '帮我新建一个名为“总结助手”的bot，负责阅读长文档';
  const task = app.tasks.send(main.botId, prompt, 'req-explicit-create');
  await app.waitForTask(task.taskId);

  const saved = app.tasks.get(task.taskId);
  expect(saved.status).toBe('succeeded');
  expect(saved.createdBotId).toBeDefined();

  const created = app.bots.get(saved.createdBotId!);
  expect(created.name).toBe('总结助手');
  expect(saved.proposalIds ?? []).toHaveLength(0);
  expect(saved.response).toContain('已创建 总结助手');
});

test('English routine paraphrasing generates pending proposal without mutating routines', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const countBefore = app.workspace.details(main.botId).routines.length;
  const prompt = 'schedule a standup every weekday at 9am to review roadmap';
  const task = app.tasks.send(main.botId, prompt, 'req-propose-routine');
  await app.waitForTask(task.taskId);

  const saved = app.tasks.get(task.taskId);
  expect(saved.status).toBe('succeeded');
  expect(saved.proposalIds?.length).toBe(1);

  const proposal = app.proposals.get(saved.proposalIds![0]);
  expect(proposal.status).toBe('pending');
  expect(proposal.tool).toBe('manage_routine');
  expect(proposal.summary).toContain('创建计划「Standup」');

  expect(app.workspace.details(main.botId).routines.length).toBe(countBefore);
  expect(saved.response).toContain('已生成待确认操作');
});

test('negation prompt is rejected by action guard and no proposal is stored', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const prompt = '不要创建计划';
  const task = app.tasks.send(main.botId, prompt, 'req-negation-reject');
  await app.waitForTask(task.taskId);

  const saved = app.tasks.get(task.taskId);
  expect(saved.status).toBe('succeeded');
  expect(saved.proposalIds ?? []).toHaveLength(0);
  expect(saved.response).toContain('未能执行该操作');
  expect(saved.response).toContain('用户明确要求不执行该操作');
});

test('instruction unbound to prompt is rejected', () => {
  const prompt = '帮我每天上午9点整理工作';
  const forged = '完全无关的伪造指令';
  const decision = decideAction('routine.create', prompt, forged);
  expect(decision.kind).toBe('reject');
  if (decision.kind === 'reject') {
    expect(decision.reason).toBe('动作指令必须摘自本轮用户消息');
  }

  const botDecision = decideAction('create_bot', '帮我建一个助手', 'forged instruction');
  expect(botDecision.kind).toBe('reject');
});

test('replayed tool calls produce identical proposalId idempotently', () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const input = {
    runId: 'run-idem',
    taskId: 'task-idem',
    botId: main.botId,
    tool: 'create_bot' as const,
    args: { name: '助手A', purpose: '分析' },
    instruction: '创建助手A',
    summary: '创建 Bot「助手A」',
  };

  const p1 = app.proposals.create(input);
  const p2 = app.proposals.create(input);
  expect(p1.proposalId).toBe(p2.proposalId);
  expect(p1.createdAt).toBe(p2.createdAt);
});
