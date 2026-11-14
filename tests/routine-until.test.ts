import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { WorkspaceService, type BotRoutine } from '../src/bots/workspace.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { shanghaiDayWindow } from '../src/models/budget-settings.js';

// R2-11: a plan can end on a date ("每天 9 点提醒我，到月底为止"); past it, the plan pauses and says why, rather than
// running on forever or failing quietly.
const fixtures: { dir: string; store?: ProductStore; workspace?: WorkspaceService; app?: Application }[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.app?.close();
    f.workspace?.close();
    f.store?.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});

const DAY = 86_400_000;
const shanghaiDate = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-routine-until-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const workspace = new WorkspaceService(store, tasks, bots);
  workspace.close();
  fixtures.push({ dir, store, workspace });
  const bot = bots.create({ name: '提醒助手', purpose: '按时提醒' }, 'bot').bot;
  return { store, tasks, workspace, bot };
}

test('a run due on the last day still runs after a sleep past midnight, then the plan pauses and says why', () => {
  const f = setup();
  const today = shanghaiDate(Date.now());
  const routine = f.workspace.createRoutine(f.bot.botId, {
    name: '下班提醒', prompt: '提醒我下班', schedule: { kind: 'interval', intervalMinutes: 60 }, until: today, requestId: 'r1',
  });
  expect(routine.until).toBe(today);
  // Due at 18:00 on the last day; the host was asleep and ticks at 00:05 the next day.
  const lastDue = Date.parse(`${today}T18:00:00+08:00`);
  f.store.put('bot-routine', routine.id, { ...routine, nextRunAt: new Date(lastDue).toISOString() });
  const afterMidnight = Date.parse(`${today}T00:05:00+08:00`) + DAY;
  f.workspace.tick(afterMidnight);
  const ended = f.store.get<BotRoutine>('bot-routine', routine.id)!;
  expect(f.tasks.list(f.bot.botId).filter(t => t.origin === 'routine')).toHaveLength(1);
  expect(ended.paused).toBe(true);
  expect(ended.lastError).toContain(`已到截止日期 ${today}`);
  // Nothing more runs.
  f.workspace.tick(afterMidnight + DAY);
  expect(f.tasks.list(f.bot.botId).filter(t => t.origin === 'routine')).toHaveLength(1);
});

test('a plan whose next run falls after its end date pauses without running', () => {
  const f = setup();
  const today = shanghaiDate(Date.now());
  const routine = f.workspace.createRoutine(f.bot.botId, {
    name: '周报', prompt: '汇总', schedule: { kind: 'interval', intervalMinutes: 60 }, until: today, requestId: 'r2',
  });
  const tomorrowNoon = Date.parse(`${today}T12:00:00+08:00`) + DAY;
  f.store.put('bot-routine', routine.id, { ...routine, nextRunAt: new Date(tomorrowNoon).toISOString() });
  f.workspace.tick(tomorrowNoon + 1);
  expect(f.tasks.list(f.bot.botId).filter(t => t.origin === 'routine')).toHaveLength(0);
  expect(f.store.get<BotRoutine>('bot-routine', routine.id)!.paused).toBe(true);
});

test('a plan confirmed from a proposal card keeps its end date, which the card names', async () => {
  const f = setup();
  const { ProposalService, proposalSummary } = await import('../src/tasks/proposals.js');
  const { BotService: Bots } = await import('../src/bots/service.js');
  const later = shanghaiDate(Date.now() + 3 * DAY);
  const args = { action: 'create', name: '日报', prompt: '提醒写日报', schedule: { kind: 'interval', intervalMinutes: 60 }, until: later };
  expect(proposalSummary('manage_routine', args, [])).toContain(`截止 ${later}`);
  const proposals = new ProposalService(f.store, new Bots(f.store), f.workspace);
  const task = f.tasks.send(f.bot.botId, '每小时提醒我写日报，到周五为止', 'p1');
  const card = proposals.create({
    runId: task.runId, taskId: task.taskId, botId: f.bot.botId, tool: 'manage_routine', args, instruction: '每小时提醒我写日报',
    summary: proposalSummary('manage_routine', args, []),
  });
  const confirmed = proposals.confirm(card.proposalId, 'confirm-1');
  expect(f.store.get<BotRoutine>('bot-routine', confirmed.result!.routineId!)!.until).toBe(later);
});

test('an ended plan can still be renamed; a one-off plan takes no end date', () => {
  const f = setup();
  const routine = f.workspace.createRoutine(f.bot.botId, {
    name: '旧名', prompt: '提醒', schedule: { kind: 'interval', intervalMinutes: 60 }, requestId: 'rename',
  });
  const yesterday = shanghaiDate(Date.now() - DAY);
  f.store.put('bot-routine', routine.id, { ...routine, until: yesterday, paused: true });
  const renamed = f.workspace.updateRoutine(f.bot.botId, routine.id, { name: '新名', until: yesterday }, routine.revision);
  expect(renamed.name).toBe('新名');
  const at = new Date(Date.now() + DAY).toISOString();
  expect(() => f.workspace.createRoutine(f.bot.botId, {
    name: '一次', prompt: '提醒', schedule: { kind: 'once', at }, until: shanghaiDate(Date.now() + 2 * DAY), requestId: 'once',
  })).toThrow('不需要截止日期');
});

test('a plan whose end date has passed cannot be resumed until the date is changed', () => {
  const f = setup();
  const routine = f.workspace.createRoutine(f.bot.botId, {
    name: '旧提醒', prompt: '提醒', schedule: { kind: 'interval', intervalMinutes: 60 }, requestId: 'old-plan',
  });
  const yesterday = shanghaiDate(Date.now() - DAY);
  f.store.put('bot-routine', routine.id, { ...routine, until: yesterday, paused: true, revision: routine.revision + 1 });
  expect(() => f.workspace.setRoutine(f.bot.botId, routine.id, false)).toThrow('已过截止日期');
  const later = shanghaiDate(Date.now() + DAY);
  const changed = f.workspace.updateRoutine(f.bot.botId, routine.id, { until: later }, routine.revision + 1);
  expect(f.workspace.setRoutine(f.bot.botId, routine.id, false).paused).toBe(false);
  expect(changed.until).toBe(later);
});

test('an end date must be a real date, not before today, and can be changed or removed', () => {
  const f = setup();
  const base = { name: '周报', prompt: '汇总本周进展', schedule: { kind: 'interval' as const, intervalMinutes: 60 } };
  expect(() => f.workspace.createRoutine(f.bot.botId, { ...base, until: '2026-13-40', requestId: 'bad' })).toThrow('截止日期');
  const yesterday = shanghaiDate(Date.now() - DAY);
  expect(() => f.workspace.createRoutine(f.bot.botId, { ...base, until: yesterday, requestId: 'old' })).toThrow('不能早于今天');
  const later = shanghaiDate(Date.now() + 10 * DAY);
  const routine = f.workspace.createRoutine(f.bot.botId, { ...base, until: later, requestId: 'ok' });
  const removed = f.workspace.updateRoutine(f.bot.botId, routine.id, { until: null }, routine.revision);
  expect(removed.until).toBeUndefined();
  const set = f.workspace.updateRoutine(f.bot.botId, routine.id, { until: later }, removed.revision);
  expect(set.until).toBe(later);
});

test('over HTTP and through the chat tool the end date is accepted and reported', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-routine-until-http-'));
  const app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  fixtures.push({ dir, app });
  const server = await createHttpServer(app);
  const main = app.bots.list().find(b => b.isMain)!;
  const later = shanghaiDate(Date.now() + 5 * DAY);
  const created = await server.inject({
    method: 'POST', url: `/api/bots/${main.botId}/routines`,
    payload: { name: '晨报', prompt: '生成晨报', schedule: { kind: 'interval', intervalMinutes: 60 }, until: later, requestId: 'h1' },
  });
  expect(created.statusCode, created.body).toBe(201);
  expect(created.json().until).toBe(later);
  const receipt = app.workspace.applyRoutineAction(main.botId, {
    action: 'create', name: '周会提醒', prompt: '提醒周会', schedule: { kind: 'interval', intervalMinutes: 120 }, until: later,
  }, 'h2');
  expect(receipt.summary).toContain(`截止 ${later}`);
  await server.close();
});
