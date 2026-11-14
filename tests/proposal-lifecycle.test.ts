import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { AppError } from '../src/contracts/domain.js';

let dir: string;
let app: Application;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-proposal-'));
  app = await openApplication({ dataDir: dir, delayMs: 10, maxRequests: 12, testSimulation: true });
});

afterEach(async () => {
  await app?.close();
  if (dir) {
    await rm(dir, { recursive: true, force: true });
  }
});

test('confirming a create_bot proposal creates the bot and marks confirmed', () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const proposal = app.proposals.create({
    runId: 'run-create',
    taskId: 'task-create',
    botId: main.botId,
    tool: 'create_bot',
    args: { name: '规划助手', purpose: '制定并跟进项目规划' },
    instruction: '帮我建一个规划助手',
    summary: '创建 Bot「规划助手」',
  });

  expect(proposal.status).toBe('pending');
  const countBefore = app.bots.list().length;

  const confirmed = app.proposals.confirm(proposal.proposalId, 'req-confirm-1');
  expect(confirmed.status).toBe('confirmed');
  expect(confirmed.result?.botId).toBeDefined();
  expect(confirmed.result?.summary).toContain('规划助手');

  expect(app.bots.list().length).toBe(countBefore + 1);
  const created = app.bots.get(confirmed.result!.botId!);
  expect(created.name).toBe('规划助手');

  // Idempotent re-confirmation
  const reconfirmed = app.proposals.confirm(proposal.proposalId, 'req-confirm-1');
  expect(reconfirmed.status).toBe('confirmed');
  expect(reconfirmed.result?.botId).toBe(confirmed.result?.botId);
  expect(app.bots.list().length).toBe(countBefore + 1);
});

test('confirming a manage_routine proposal creates the routine', () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const proposal = app.proposals.create({
    runId: 'run-routine',
    taskId: 'task-routine',
    botId: main.botId,
    tool: 'manage_routine',
    args: {
      action: 'create',
      name: '晨会提醒',
      prompt: '整理晨会纪要',
      schedule: {
        kind: 'calendar',
        timeZone: 'Asia/Shanghai',
        weekdays: [1, 2, 3, 4, 5],
        times: ['09:30'],
      },
    },
    instruction: 'schedule standup at 9:30am',
    summary: '创建计划「晨会提醒」· 工作日 09:30',
  });

  const routinesBefore = app.workspace.details(main.botId).routines.length;
  const confirmed = app.proposals.confirm(proposal.proposalId, 'req-confirm-2');
  expect(confirmed.status).toBe('confirmed');
  expect(confirmed.result?.routineId).toBeDefined();

  const routinesAfter = app.workspace.details(main.botId).routines;
  expect(routinesAfter.length).toBe(routinesBefore + 1);
  const created = routinesAfter.find(r => r.id === confirmed.result!.routineId);
  expect(created).toBeDefined();
  expect(created!.name).toBe('晨会提醒');
});

test('dismissing a proposal marks dismissed and prevents subsequent confirmation', () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const proposal = app.proposals.create({
    runId: 'run-dismiss',
    taskId: 'task-dismiss',
    botId: main.botId,
    tool: 'create_bot',
    args: { name: '临时助手', purpose: '测试' },
    instruction: '建临时助手',
    summary: '创建 Bot「临时助手」',
  });

  const dismissed = app.proposals.dismiss(proposal.proposalId);
  expect(dismissed.status).toBe('dismissed');

  // Idempotent dismiss
  const redismissed = app.proposals.dismiss(proposal.proposalId);
  expect(redismissed.status).toBe('dismissed');

  // Confirmation fails on dismissed proposal
  expect(() => app.proposals.confirm(proposal.proposalId, 'req-after-dismiss')).toThrow(AppError);
});

test('HTTP endpoints support proposal confirm, dismiss, and chat listing', async () => {
  const main = app.bots.list().find(b => b.isMain)!;
  const server = await createHttpServer(app);
  try {
    const proposal = app.proposals.create({
      runId: 'run-http',
      taskId: 'task-http',
      botId: main.botId,
      tool: 'create_bot',
      args: { name: '接口助手', purpose: '测试接口' },
      instruction: '建接口助手',
      summary: '创建 Bot「接口助手」',
    });

    const chatRes = await server.inject(`/api/bots/${main.botId}/chat`);
    expect(chatRes.statusCode).toBe(200);
    const chat = chatRes.json<{ proposals: { proposalId: string }[] }>();
    expect(chat.proposals.some(p => p.proposalId === proposal.proposalId)).toBe(true);

    const confirmRes = await server.inject({
      method: 'POST',
      url: `/api/proposals/${proposal.proposalId}/confirm`,
      payload: { requestId: 'req-http-confirm' },
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmed = confirmRes.json<{ status: string; result?: { botId?: string } }>();
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.result?.botId).toBeDefined();

    // Create another proposal and dismiss via HTTP
    const proposal2 = app.proposals.create({
      runId: 'run-http-2',
      taskId: 'task-http-2',
      botId: main.botId,
      tool: 'create_bot',
      args: { name: '被取消助手', purpose: '测试取消' },
      instruction: '建被取消助手',
      summary: '创建 Bot「被取消助手」',
    });

    const dismissRes = await server.inject({
      method: 'POST',
      url: `/api/proposals/${proposal2.proposalId}/dismiss`,
    });
    expect(dismissRes.statusCode).toBe(200);
    const dismissed = dismissRes.json<{ status: string }>();
    expect(dismissed.status).toBe('dismissed');
  } finally {
    await server.close();
  }
});
