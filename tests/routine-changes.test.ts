import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { WorkspaceService, type BotRoutine } from '../src/bots/workspace.js';
import { NotificationService, recordRoutineResult, type NotificationRecord } from '../src/notifications/service.js';
import { buildConversationInstructions } from '../src/runtime/instructions.js';
import { RoutineEntry } from '../web/src/BotDetails';

// Research #5 (ChatGPT monitoring tasks): a plan that watches something should tell you when it changed, not every
// hour that nothing did. The run still happens and stays in the chat; only the reminder is skipped.
const fixtures: { dir: string; store: ProductStore; workspace: WorkspaceService }[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.workspace.close();
    f.store.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-routine-changes-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const workspace = new WorkspaceService(store, tasks, bots);
  workspace.close();
  fixtures.push({ dir, store, workspace });
  const bot = bots.create({ name: '仓库观察', purpose: '看新 issue' }, 'bot').bot;
  return { store, tasks, workspace, bot };
}

function runOnce(f: ReturnType<typeof setup>, onlyChanges: boolean, requestId: string) {
  const routine = f.workspace.createRoutine(f.bot.botId, {
    name: '新 issue', prompt: '看看仓库有没有新 issue', schedule: { kind: 'interval', intervalMinutes: 60 },
    notifyOnlyOnChange: onlyChanges, requestId,
  });
  f.workspace.tick(Date.parse(routine.nextRunAt!) + 1);
  const taskId = f.store.get<BotRoutine>('bot-routine', routine.id)!.lastTaskId!;
  return { routine, task: f.tasks.get(taskId) };
}

test('a run with no change of a watching plan is kept but does not remind, and reads as unchanged', () => {
  const f = setup();
  const { routine, task } = runOnce(f, true, 'w1');
  expect(routine.notifyOnlyOnChange).toBe(true);
  expect(task.routineExecution?.onlyChanges).toBe(true);
  const reply = '【无变化】\n已检查 acme/widgets，和上次一样没有新的 issue。';
  f.store.transaction(() => recordRoutineResult(f.store, task, 'succeeded', reply));
  const record = f.store.get<NotificationRecord>('notification', `routine:${task.taskId}`)!;
  expect(record).toMatchObject({ status: 'skipped', reason: 'unchanged' });
  expect(record.seenAt).toBeDefined();
  const [item] = new NotificationService(f.store).inbox();
  expect(item).toMatchObject({ taskId: task.taskId, unchanged: true, unread: false });
});

test('a run that found something still reminds, and a plain plan always reminds', () => {
  const f = setup();
  const watching = runOnce(f, true, 'w2').task;
  f.store.transaction(() => recordRoutineResult(f.store, watching, 'succeeded', '有 1 个新 issue：登录页白屏。'));
  expect(f.store.get<NotificationRecord>('notification', `routine:${watching.taskId}`)!.status).toBe('pending');
  const plain = runOnce(f, false, 'p1').task;
  expect(plain.routineExecution?.onlyChanges).toBeUndefined();
  f.store.transaction(() => recordRoutineResult(f.store, plain, 'succeeded', '【无变化】和上次一样。'));
  expect(f.store.get<NotificationRecord>('notification', `routine:${plain.taskId}`)!.status).toBe('pending');
});

test('the run is told how to report no change, and the plan row says it only reminds on change', () => {
  const f = setup();
  const { task } = runOnce(f, true, 'w3');
  const text = buildConversationInstructions({
    task, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: [],
  });
  expect(text).toContain('第一行只写“【无变化】”');
  const row = renderToStaticMarkup(createElement(RoutineEntry, {
    routine: { id: 'r', name: '新 issue', prompt: 'x', paused: false, revision: 1, scheduleLabel: '每 60 分钟', notifyOnlyOnChange: true },
    disabled: false, onToggle() {}, onEdit() {}, onDelete() {},
  }));
  expect(row).toContain('有变化才提醒');
});

test('each watching run carries the previous run result, so plans without chat history can compare too', () => {
  const f = setup();
  const { routine, task: first } = runOnce(f, true, 'prev1');
  expect(first.previousRun).toBeUndefined();
  f.tasks.finish(first.taskId, 'succeeded', '有 2 个新 issue：#5、#6。');
  const current = f.store.get<BotRoutine>('bot-routine', routine.id)!;
  f.workspace.tick(Date.parse(current.nextRunAt!) + 1);
  const second = f.tasks.get(f.store.get<BotRoutine>('bot-routine', routine.id)!.lastTaskId!);
  expect(second.taskId).not.toBe(first.taskId);
  expect(second.previousRun).toMatchObject({ taskId: first.taskId, response: '有 2 个新 issue：#5、#6。' });
  const text = buildConversationInstructions({
    task: second, live: true, allowedCreate: false, allowedRoutine: false, allowedDelegate: false, toolNames: [],
  });
  expect(text).toContain('previousRun');
});

test('the mark counts only on its own first line, and an unchanged run does not read as seen by the user', async () => {
  const f = setup();
  const { task } = runOnce(f, true, 'line1');
  f.store.transaction(() => recordRoutineResult(f.store, task, 'succeeded', '【无变化】但新增了 #7'));
  expect(f.store.get<NotificationRecord>('notification', `routine:${task.taskId}`)!.status).toBe('pending');
  const { deliveryLabel } = await import('../web/src/notification-view.js');
  const label = deliveryLabel({ kind: 'routine', status: 'skipped', reason: 'unchanged', seenAt: new Date().toISOString() });
  expect(label).not.toContain('已查看');
});

test('a watching plan confirmed from a proposal card keeps the option, which the card names', async () => {
  const f = setup();
  const { ProposalService, proposalSummary } = await import('../src/tasks/proposals.js');
  const args = {
    action: 'create', name: '新 issue', prompt: '看看有没有新 issue', schedule: { kind: 'interval', intervalMinutes: 60 },
    notifyOnlyOnChange: true,
  };
  expect(proposalSummary('manage_routine', args, [])).toContain('有变化才提醒');
  const proposals = new ProposalService(f.store, new BotService(f.store), f.workspace);
  const task = f.tasks.send(f.bot.botId, '每小时看看仓库，有新 issue 再告诉我', 'pc1');
  const card = proposals.create({
    runId: task.runId, taskId: task.taskId, botId: f.bot.botId, tool: 'manage_routine', args, instruction: '每小时看看仓库',
    summary: proposalSummary('manage_routine', args, []),
  });
  const routineId = proposals.confirm(card.proposalId, 'pc-confirm').result!.routineId!;
  expect(f.store.get<BotRoutine>('bot-routine', routineId)!.notifyOnlyOnChange).toBe(true);
});

