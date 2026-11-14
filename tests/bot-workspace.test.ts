import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
let app: Application; let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-workspace-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
});
afterEach(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
test('unknown explicit name cannot fall back to the sole plan, but a unique pronoun can',()=>{
 const bot=app.bots.list()[0];const r=app.workspace.createRoutine(bot.botId,{name:'会前准备',prompt:'准备会议',intervalMinutes:60,requestId:'unknown-name-plan'});
 const wrong=app.tasks.send(bot.botId,'暂停预算报告计划','unknown-name');
 expect(()=>app.workspace.executeForTask(wrong.taskId,{action:'pause',routineId:r.id})).toThrow();expect(app.workspace.details(bot.botId).routines[0].paused).toBe(false);
 const deictic=app.tasks.send(bot.botId,'暂停刚才的计划','unique-pronoun');
 expect(app.workspace.executeForTask(deictic.taskId,{action:'pause',routineId:r.id}).routine!.paused).toBe(true);
});
test('Bot library is durable, scoped and captured for new tasks only', async () => {
  const a = app.bots.create({ name: 'A' }, 'a').bot; const b = app.bots.create({ name: 'B' }, 'b').bot;
  const note = app.workspace.addLibrary(a.botId, { title: '会议规则', content: '准备三项议程', requestId: 'note' });
  expect(app.workspace.addLibrary(a.botId, { title: '会议规则', content: '准备三项议程', requestId: 'note' }).id).toBe(note.id);
  const task = app.tasks.send(a.botId, '准备会议', 'task');
  expect(task.libraryContext?.map(x => x.content)).toEqual(['准备三项议程']);
  expect(app.workspace.details(b.botId).library).toHaveLength(0);
  expect(() => app.library.delete(b.botId, note.id)).toThrow();
  app.library.delete(a.botId, note.id);
  expect(app.tasks.get(task.taskId).libraryContext).toHaveLength(1);
  await app.close();
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  expect(app.workspace.details(a.botId).library).toHaveLength(0);
});
test('due routine admits once across restart with stable occurrence and honors pause/archive', async () => {
  const bot = app.bots.create({ name: 'Routine bot' }, 'bot').bot;
  const r = app.workspace.createRoutine(bot.botId, { name: '会前准备', prompt: '列议程', intervalMinutes: 5, requestId: 'r' });
  const due = Date.parse(r.nextRunAt!);
  app.workspace.tick(due); app.workspace.tick(due);
  expect(app.tasks.list(bot.botId)).toHaveLength(1);
  await app.close();
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  app.workspace.tick(due); expect(app.tasks.list(bot.botId)).toHaveLength(1);
  app.workspace.setRoutine(bot.botId, r.id, true); app.workspace.tick(due + 600000);
  expect(app.tasks.list(bot.botId)).toHaveLength(1);
  app.workspace.setRoutine(bot.botId, r.id, false);
  await app.archiveBot(bot.botId); app.workspace.tick(Date.now() + 600000);
  expect(app.tasks.list(bot.botId)).toHaveLength(1);
});

test('calendar/once routines are versioned, coalesce missed times and stop once after admission', () => {
  const bot = app.bots.create({ name: 'Calendar' }, 'calendar-bot').bot;
  const calendar = app.workspace.createRoutine(bot.botId, { name: '日常准备', prompt: '准备资料', schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [0,1,2,3,4,5,6], times: ['09:00', '18:00'] }, requestId: 'calendar' });
  const delayed = Date.parse(calendar.nextRunAt!) + 3 * 86400000;
  app.workspace.tick(delayed); app.workspace.tick(delayed);
  expect(app.tasks.list(bot.botId)).toHaveLength(1);
  expect(Date.parse(app.workspace.details(bot.botId).routines[0].nextRunAt!)).toBeGreaterThan(delayed);
  const at = new Date(Date.now() + 3600000).toISOString();
  const once = app.workspace.createRoutine(bot.botId, { name: '只做一次', prompt: '整理资料', schedule: { kind: 'once', at }, requestId: 'once' });
  app.workspace.tick(Date.parse(at)); app.workspace.tick(Date.parse(at) + 86400000);
  const fired = app.workspace.details(bot.botId).routines.find(r => r.id === once.id)!;
  expect(fired.paused).toBe(true); expect(fired.nextRunAt).toBeUndefined();
  expect(app.tasks.list(bot.botId).filter(t => t.prompt === '整理资料')).toHaveLength(1);
  expect(() => app.workspace.createRoutine(bot.botId, { name: '过去', prompt: '整理', schedule: { kind: 'once', at: '2020-01-01T00:00:00Z' }, requestId: 'past' })).toThrow('未来');
  const changed = app.workspace.updateRoutine(bot.botId, calendar.id, { schedule: { kind: 'interval', intervalMinutes: 10 } }, calendar.revision);
  expect(changed.revision).toBe(2); expect(changed.intervalMinutes).toBe(10);
  expect(() => app.workspace.updateRoutine(bot.botId, calendar.id, { name: '旧修改' }, 1)).toThrow('版本');
});

test('legacy interval records get read fallback without storage rewrite; soft deletion preserves history', async () => {
  const { ProductStore } = await import('../src/storage/product-store.js');
  const bot = app.bots.create({ name: 'Legacy' }, 'legacy-bot').bot;
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const legacy = { id: 'legacy', botId: bot.botId, name: '旧计划', prompt: '准备', intervalMinutes: 5, paused: false, nextRunAt: new Date(Date.now() + 600000).toISOString() };
  store.put('bot-routine', legacy.id, legacy);
  const read = app.workspace.details(bot.botId).routines[0];
  expect(read.revision).toBe(1); expect(read.schedule).toEqual({ kind: 'interval', intervalMinutes: 5 });
  expect(store.get('bot-routine', legacy.id)).toEqual(legacy);
  const deleted = app.workspace.deleteRoutine(bot.botId, legacy.id);
  expect(deleted.deleted).toBe(true); expect(deleted.paused).toBe(true);
  expect(app.workspace.details(bot.botId).routines).toHaveLength(0);
  expect(store.get<{ deleted: boolean }>('bot-routine', legacy.id)?.deleted).toBe(true);
  app.workspace.tick(Date.now() + 3600000); expect(app.tasks.list(bot.botId)).toHaveLength(0); store.close();
});

test('routine tool executes one durable operation per task, preserves original receipt across replay/restart', async () => {
  const bot = app.bots.create({ name: 'Owner' }, 'receipt-bot').bot;
  const task = app.tasks.send(bot.botId, '每天早上9点帮我准备会议资料', 'routine-create-task');
  const args = { action: 'create' as const, name: '会前准备', prompt: '准备会议资料', schedule: { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [0,1,2,3,4,5,6], times: ['09:00'] } };
  const receipt = app.workspace.executeForTask(task.taskId, args);
  expect(receipt.summary).toContain('已创建'); expect(app.tasks.get(task.taskId).routineResult?.routineId).toBe(receipt.routineId);
  expect(app.workspace.executeForTask(task.taskId, { ...args, name: '不同模型重放参数' })).toEqual(receipt);
  expect(app.workspace.details(bot.botId).routines).toHaveLength(1);
  await app.close();
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  expect(app.workspace.executeForTask(task.taskId, args)).toEqual(receipt);
  expect(app.workspace.details(bot.botId).routines).toHaveLength(1);
});

test('routine actions enforce current bot scope, explicit intent, cancellation and snapshot revisions', () => {
  const bot = app.bots.create({ name: 'A' }, 'scope-a').bot; const other = app.bots.create({ name: 'B' }, 'scope-b').bot;
  const routine = app.workspace.createRoutine(bot.botId, { name: '计划', prompt: '准备资料', intervalMinutes: 5, requestId: 'scope-r' });
  const otherRoutine = app.workspace.createRoutine(other.botId, { name: '外部计划', prompt: '准备资料', intervalMinutes: 5, requestId: 'scope-other-r' });
  const task = app.tasks.send(bot.botId, '暂停这个计划', 'pause-r-task');
  expect(() => app.workspace.executeForTask(task.taskId, { action: 'pause', routineId: otherRoutine.id })).toThrow('不存在');
  const pause = app.workspace.executeForTask(task.taskId, { action: 'pause', routineId: routine.id });
  expect(pause.routine?.paused).toBe(true);
  const stale = app.tasks.send(bot.botId, '修改这个计划', 'update-r-task');
  app.workspace.setRoutine(bot.botId, routine.id, false);
  expect(() => app.workspace.executeForTask(stale.taskId, { action: 'update', routineId: routine.id, name: '旧任务修改', expectedRevision: pause.routine!.revision })).toThrow('版本');
  const denied = app.tasks.send(bot.botId, '不要创建定时计划', 'denied-r-task');
  expect(() => app.workspace.executeForTask(denied.taskId, { action: 'create', name: '误建', prompt: '准备', schedule: { kind: 'interval', intervalMinutes: 5 } })).toThrow('未授权');
  const cancelled = app.tasks.send(bot.botId, '删除这个计划', 'cancelled-r-task'); app.tasks.patch(cancelled.taskId, { status: 'cancelled' });
  expect(() => app.workspace.executeForTask(cancelled.taskId, { action: 'delete', routineId: routine.id })).toThrow('停止');
  const automated = app.tasks.send(bot.botId, '每天帮我准备会议资料', 'recursive-r-task', { origin: 'routine' });
  expect(() => app.workspace.executeForTask(automated.taskId, { action: 'create', name: '递归', prompt: '准备', schedule: { kind: 'interval', intervalMinutes: 5 } })).toThrow('未授权');
});

test('resume honors archive and stale scheduler guard prevents admission after another device changes routine', async () => {
  const { vi } = await import('vitest');
  const bot = app.bots.create({ name: 'Guard' }, 'guard-bot').bot;
  const routine = app.workspace.createRoutine(bot.botId, { name: '准备', prompt: '准备资料', intervalMinutes: 5, requestId: 'guard-r' });
  const send = app.tasks.send.bind(app.tasks);
  const spy = vi.spyOn(app.tasks, 'send').mockImplementation((...args) => { app.workspace.setRoutine(bot.botId, routine.id, true); return send(...args); });
  app.workspace.tick(Date.parse(routine.nextRunAt!));
  expect(app.tasks.list(bot.botId)).toHaveLength(0); spy.mockRestore();
  await app.archiveBot(bot.botId);
  expect(() => app.workspace.setRoutine(bot.botId, routine.id, false)).toThrow('恢复归档');
});

test('named routine authority rejects wrong, duplicated or unspecified targets and permits explicit unique ids', () => {
  const bot = app.bots.create({ name: 'Targets' }, 'target-bot').bot;
  const make = (name: string, requestId: string) => app.workspace.createRoutine(bot.botId, { name, prompt: '准备资料', intervalMinutes: 5, requestId });
  const a = make('会前准备', 'target-a'); const b = make('晚间复盘', 'target-b');
  const named = app.tasks.send(bot.botId, '暂停会前准备计划', 'target-named');
  expect(() => app.workspace.executeForTask(named.taskId, { action: 'pause', routineId: b.id })).toThrow('名称不一致');
  const vague = app.tasks.send(bot.botId, '暂停这个计划', 'target-vague');
  expect(() => app.workspace.executeForTask(vague.taskId, { action: 'pause', routineId: a.id })).toThrow('多个');
  make('会前准备', 'target-duplicate');
  const duplicate = app.tasks.send(bot.botId, '暂停会前准备计划', 'target-dupe');
  expect(() => app.workspace.executeForTask(duplicate.taskId, { action: 'pause', routineId: a.id })).toThrow('多个');
  const precise = app.tasks.send(bot.botId, `暂停计划 ${a.id}`, 'target-precise');
  expect(app.workspace.executeForTask(precise.taskId, { action: 'pause', routineId: a.id }).routine?.paused).toBe(true);
  expect(() => app.workspace.deleteRoutine(bot.botId, a.id, 1)).toThrow('版本');
  const listed = app.tasks.send(bot.botId, '列出所有计划', 'target-list');
  expect(app.workspace.executeForTask(listed.taskId, { action: 'list' }).summary).toContain('会前准备');
  expect(app.workspace.executeForTask(listed.taskId, { action: 'list' }).summary).toContain('已暂停');
});

test('exhausted live budget defers due routines until a Shanghai new day, then coalesces one admission', async () => {
  const { ProductStore } = await import('../src/storage/product-store.js');
  const { BotService } = await import('../src/bots/service.js');
  const { TaskService } = await import('../src/tasks/service.js');
  const { WorkspaceService } = await import('../src/bots/workspace.js');
  const { shanghaiDayWindow } = await import('../src/models/budget-settings.js');
  // Standalone product fixture has no dispatcher, Pi runtime, credentials or provider.
  const store = new ProductStore(join(dir, 'budget-fixture.sqlite')); const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 1); const workspace = new WorkspaceService(store, tasks, bots); workspace.close();
  try {
    const bot = bots.create({ name: 'Budget' }, 'budget-bot').bot;
    const routine = workspace.createRoutine(bot.botId, { name: '预算恢复后整理', prompt: '整理资料', intervalMinutes: 5, requestId: 'budget-r' });
    const due = Date.parse(routine.nextRunAt!);
    store.put('settings', 'model', { mode: 'chatgpt', providerId: 'openai', modelId: 'gpt-6.1-sol' });
    store.put('settings', 'model-budget', { dailyLiveRequests: 1, perTaskRequests: 12 });
    store.db.prepare('INSERT INTO calls(id,run_id,status,created_at,provider) VALUES(?,?,?,?,?)').run('fixture-call', 'fixture', 'completed', new Date(due).toISOString(), 'openai');
    // The routine is due five minutes after the real clock; keep the second tick on the same Shanghai day,
    // or the budget legitimately resets when this runs shortly before midnight.
    const sameDayLater = Math.min(due + 600000, Date.parse(shanghaiDayWindow(due).end) - 1);
    workspace.tick(due); workspace.tick(sameDayLater);
    expect(tasks.list(bot.botId)).toHaveLength(0);
    const pending = workspace.details(bot.botId).routines[0];
    expect(pending.nextRunAt).toBe(routine.nextRunAt); expect(pending.paused).toBe(false);
    expect(pending.lastError).toBe('等待每日模型预算恢复');
    const nextDay = Date.parse(shanghaiDayWindow(due).end);
    workspace.tick(nextDay); workspace.tick(nextDay);
    expect(tasks.list(bot.botId)).toHaveLength(1);
    const resumed = workspace.details(bot.botId).routines[0];
    expect(resumed.lastError).toBeUndefined(); expect(Date.parse(resumed.nextRunAt!)).toBeGreaterThan(nextDay);
  } finally { workspace.close(); store.close(); }
});

test('a deprecated legacy selection does not hold routines behind the live budget', async () => {
  const { ProductStore } = await import('../src/storage/product-store.js');
  const { BotService } = await import('../src/bots/service.js');
  const { TaskService } = await import('../src/tasks/service.js');
  const { WorkspaceService } = await import('../src/bots/workspace.js');
  const store = new ProductStore(join(dir, 'deprecated-fixture.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 1);
  const workspace = new WorkspaceService(store, tasks, bots);
  workspace.close();
  try {
    const bot = bots.create({ name: 'Deprecated' }, 'deprecated-bot').bot;
    const at = new Date(Date.now() + 3600000).toISOString();
    workspace.createRoutine(bot.botId, { name: '一次整理', prompt: '整理资料', schedule: { kind: 'once', at }, requestId: 'deprecated-r' });
    store.put('settings', 'model', { mode: 'chatgpt', providerId: 'openai', modelId: 'gpt-6.1-sol', deprecated: true });
    store.put('settings', 'model-budget', { dailyLiveRequests: 0, perTaskRequests: 12 });
    workspace.tick(Date.parse(at));
    expect(tasks.list(bot.botId)).toHaveLength(1);
    expect(workspace.details(bot.botId).routines[0].lastError).toBeUndefined();
  } finally {
    workspace.close();
    store.close();
  }
});

test('zero live budget keeps one-time occurrence pending; raising cap fires once and clears nextRunAt', async () => {
  const { ProductStore } = await import('../src/storage/product-store.js');
  const { BotService } = await import('../src/bots/service.js');
  const { TaskService } = await import('../src/tasks/service.js');
  const { WorkspaceService } = await import('../src/bots/workspace.js');
  const store = new ProductStore(join(dir, 'zero-budget-fixture.sqlite')); const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 1); const workspace = new WorkspaceService(store, tasks, bots); workspace.close();
  try {
    const bot = bots.create({ name: 'Once budget' }, 'once-budget-bot').bot;
    const at = new Date(Date.now() + 3600000).toISOString();
    const routine = workspace.createRoutine(bot.botId, { name: '一次整理', prompt: '整理资料', schedule: { kind: 'once', at }, requestId: 'once-budget-r' });
    store.put('settings', 'model', { mode: 'chatgpt', providerId: 'openai', modelId: 'gpt-6.1-sol' });
    store.put('settings', 'model-budget', { dailyLiveRequests: 0, perTaskRequests: 12 });
    workspace.tick(Date.parse(at)); workspace.tick(Date.parse(at) + 600000);
    expect(tasks.list(bot.botId)).toHaveLength(0);
    expect(workspace.details(bot.botId).routines[0]).toMatchObject({ paused: false, nextRunAt: routine.nextRunAt, lastError: '等待每日模型预算恢复' });
    store.put('settings', 'model-budget', { dailyLiveRequests: 1, perTaskRequests: 12 });
    workspace.tick(Date.parse(at) + 600000); workspace.tick(Date.parse(at) + 600000);
    expect(tasks.list(bot.botId)).toHaveLength(1);
    const fired = workspace.details(bot.botId).routines[0];
    expect(fired.paused).toBe(true); expect(fired.nextRunAt).toBeUndefined(); expect(fired.lastError).toBeUndefined();
  } finally { workspace.close(); store.close(); }
});

test('a hand-written note obeys the same 100-note limit as an imported file', () => {
  const bot = app.bots.list()[0];
  for (let i = 0; i < 100; i++) {
    app.workspace.addLibrary(bot.botId, { title: `笔记 ${i}`, content: '内容', requestId: `limit-${i}` });
  }
  expect(() => app.workspace.addLibrary(bot.botId, { title: '第 101 篇', content: '内容', requestId: 'limit-100' }))
    .toThrow('每位助手最多保留 100 项资料');
});

test('a new task carries the newest notes even when a Bot already holds more than 100', () => {
  const bot = app.bots.list()[0];
  // Notes written before the limit applied to hand-written notes can exceed 100.
  for (let i = 0; i < 101; i++) {
    const note = { id: `old-${i}`, botId: bot.botId, title: `笔记 ${i}`, content: '内容', revision: 1, createdAt: new Date().toISOString() };
    app.store.put('bot-library', note.id, note);
  }
  const task = app.tasks.send(bot.botId, '整理资料', 'over-limit');
  expect(task.libraryContext?.map(note => note.title).at(-1)).toBe('笔记 100');
});
