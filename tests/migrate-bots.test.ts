import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { LibraryService } from '../src/bots/library.js';
import { MemoryService } from '../src/bots/memory.js';
import { WorkspaceService, type BotRoutine } from '../src/bots/workspace.js';
import { DeliverableService } from '../src/tasks/deliverables.js';
import { updateBudgetSettings, readBudgetSettings } from '../src/models/budget-settings.js';
import { tryAcquireHostLock } from '../src/app/host-lock.js';
import { listSourceBots, migrateBots } from '../src/app/migrate.js';
import type { BotDefinition, TaskRecord, BotMemory } from '../src/contracts/domain.js';
import type { Deliverable } from '../src/contracts/deliverable.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function temp(prefix: string) { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; }

const REPORT = '# 项目晨报\n\n- 帮助页周一上线\n- 导出按钮报错\n- 截图待核';

async function sourceEnvironment() {
  const dir = temp('dailybot-migrate-source-');
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const deliverables = new DeliverableService(store);
  tasks.setDeliverableService(deliverables);
  const library = new LibraryService(store, bots, join(dir, 'library-files'));
  const memory = new MemoryService(store, bots);
  const workspace = new WorkspaceService(store, tasks, bots);
  workspace.close();
  const keep = bots.create({ name: '会议助手', purpose: '晨报' }, 'keep').bot;
  const other = bots.create({ name: '测试助手', purpose: '验收' }, 'other').bot;
  const note = library.import(keep.botId, { requestId: 'n1', fileName: '资料.md', content: '帮助页周一上线' });
  const docx = readFileSync(new URL('./fixtures/sample.docx', import.meta.url)).toString('base64');
  const doc = await library.importDocument(keep.botId, { requestId: 'd1', fileName: '周报.docx', bytes: docx });
  const done = tasks.send(keep.botId, '生成晨报', 't1');
  tasks.finish(done.taskId, 'succeeded', REPORT);
  const pending = tasks.send(keep.botId, '还在跑', 't2');
  tasks.send(other.botId, '别的助手的任务', 't3');
  const routine = workspace.createRoutine(keep.botId, {
    name: '每日晨报', prompt: '生成晨报', schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], times: ['09:00'] },
    requestId: 'r1', source: { taskId: done.taskId, materials: 'snapshot', title: '项目晨报' },
  });
  const remembered = memory.add(keep.botId, { content: '周会在周一 10 点', requestId: 'm1' });
  updateBudgetSettings(store, { dailyLiveRequests: 42, perTaskRequests: 7 });
  writeFileSync(join(dir, 'credentials.json'), '{"secret":"not-copied-by-default"}', { mode: 0o600 });
  store.close();
  return { dir, keep, other, note, doc, done, pending, routine, remembered };
}

test('listing a source environment describes each Bot without touching it', async () => {
  const env = await sourceEnvironment();
  // Read-only access may add SQLite's -wal/-shm companions; the database itself must stay byte-identical.
  const before = readFileSync(join(env.dir, 'product.sqlite'));
  const listed = listSourceBots(env.dir);
  expect(Buffer.compare(readFileSync(join(env.dir, 'product.sqlite')), before)).toBe(0);
  expect(readdirSync(env.dir).filter(f => f === 'product.sqlite' || f === 'credentials.json')).toHaveLength(2);
  const keep = listed.find(b => b.botId === env.keep.botId)!;
  expect(keep).toMatchObject({
    name: '会议助手', isMain: false, messages: 4, tasks: 2, unfinishedTasks: 1, routines: 1, notes: 2, memories: 1, results: 1,
  });
  expect(listed.find(b => b.isMain)?.name).toBe('Daily');
});

test('migrating one Bot copies its history and material, pauses its plans and skips unfinished work', async () => {
  const env = await sourceEnvironment();
  const target = temp('dailybot-migrate-target-');
  const result = migrateBots({ from: env.dir, to: target, botIds: [env.keep.botId] });
  expect(result.migrated).toHaveLength(1);
  expect(result.manifestPath && existsSync(result.manifestPath)).toBe(true);
  const store = new ProductStore(join(target, 'product.sqlite'));
  try {
    const bots = store.list<BotDefinition & { migratedFrom?: { botId: string } }>('bot');
    const copied = bots.find(b => b.name === '会议助手')!;
    expect(copied.botId).not.toBe(env.keep.botId);
    expect(copied.migratedFrom?.botId).toBe(env.keep.botId);
    expect(bots.some(b => b.name === '测试助手')).toBe(false);
    expect(bots.filter(b => b.isMain)).toHaveLength(1);
    const tasks = store.listWhere<TaskRecord>('task', { botId: copied.botId });
    expect(tasks.map(t => [t.taskId, t.status])).toEqual([[env.done.taskId, 'succeeded']]);
    expect(tasks[0].botSnapshot.botId).toBe(copied.botId);
    const chat = store.chat(copied.botId);
    expect(chat.map(m => m.role)).toEqual(['assistant', 'user', 'assistant', 'user']);
    expect(chat.filter(m => m.taskId === env.pending.taskId)).toHaveLength(0);
    expect(chat.filter(m => m.taskId === env.done.taskId)).toHaveLength(2);
    const notes = store.listWhere<{ id: string; document?: unknown }>('bot-library', { botId: copied.botId });
    expect(notes.map(n => n.id).sort()).toEqual([env.doc.id, env.note.id].sort());
    expect(store.get('bot-library-rev', `${env.note.id}:1`)).toBeTruthy();
    expect(existsSync(join(target, 'library-files', env.doc.id))).toBe(true);
    const routine = store.get<BotRoutine>('bot-routine', env.routine.id)!;
    expect(routine).toMatchObject({ botId: copied.botId, paused: true, source: { taskId: env.done.taskId } });
    expect(routine.nextRunAt).toBeUndefined();
    expect(store.get<BotMemory>('bot-memory', env.remembered.id)?.botId).toBe(copied.botId);
    const results = store.listWhere<Deliverable>('deliverable', { botId: copied.botId });
    expect(results.map(d => d.taskId)).toEqual([env.done.taskId]);
    expect(readBudgetSettings(store)).toEqual({ dailyLiveRequests: 100, perTaskRequests: 12 });
    expect(existsSync(join(target, 'credentials.json'))).toBe(false);
    expect((store.db.prepare('SELECT count(*) AS n FROM outbox').get() as { n: number }).n).toBe(0);
  } finally {
    store.close();
  }
  const manifest = JSON.parse(readFileSync(result.manifestPath!, 'utf8'));
  expect(manifest.bots[0]).toMatchObject({ from: env.keep.botId, name: '会议助手', skippedTasks: 1 });
  const again = migrateBots({ from: env.dir, to: target, botIds: [env.keep.botId] });
  expect(again.migrated).toHaveLength(0);
  expect(again.skipped[0].reason).toContain('已迁入');
  const dry = migrateBots({ from: env.dir, to: target, botIds: [env.keep.botId], dryRun: true });
  expect(dry.migrated).toHaveLength(0);
  expect(dry.skipped[0].reason).toContain('已迁入');
});

test('conversation summaries stay behind and a target holding the same ids is refused', async () => {
  const env = await sourceEnvironment();
  const source = new ProductStore(join(env.dir, 'product.sqlite'));
  source.put('bot-summary-latest', env.keep.botId, { botId: env.keep.botId, version: 1, content: '旧摘要', throughSeq: 3 });
  source.close();
  const target = temp('dailybot-migrate-target-');
  migrateBots({ from: env.dir, to: target, botIds: [env.keep.botId] });
  const store = new ProductStore(join(target, 'product.sqlite'));
  try {
    expect(store.list('bot-summary-latest')).toHaveLength(0);
    // Pretend the target already holds the source's note (e.g. a restore): the copy must not merge into it.
    const copied = store.list<BotDefinition & { migratedFrom?: { botId: string } }>('bot').find(b => b.migratedFrom)!;
    store.put('bot', copied.botId, { ...copied, migratedFrom: undefined });
  } finally {
    store.close();
  }
  const refused = migrateBots({ from: env.dir, to: target, botIds: [env.keep.botId] });
  expect(refused.migrated).toHaveLength(0);
  expect(refused.skipped[0].reason).toContain('同样 id');
});

test('dry run writes nothing; explicit flags copy budget and credentials; a locked target is refused', async () => {
  const env = await sourceEnvironment();
  const target = temp('dailybot-migrate-target-');
  const dry = migrateBots({ from: env.dir, to: target, botIds: [env.keep.botId], dryRun: true });
  expect(dry.migrated[0].counts.tasks).toBe(1);
  expect(existsSync(join(target, 'product.sqlite'))).toBe(false);
  migrateBots({ from: env.dir, to: target, botIds: [], withBudget: true, withCredentials: true });
  const store = new ProductStore(join(target, 'product.sqlite'));
  try { expect(readBudgetSettings(store)).toEqual({ dailyLiveRequests: 42, perTaskRequests: 7 }); } finally { store.close(); }
  expect(readFileSync(join(target, 'credentials.json'), 'utf8')).toContain('not-copied-by-default');
  const lock = tryAcquireHostLock(target);
  try {
    expect(() => migrateBots({ from: env.dir, to: target, botIds: [env.keep.botId] })).toThrow('目标目录');
  } finally { lock?.release(); }
  mkdirSync(join(target, 'backups'), { recursive: true });
  migrateBots({ from: env.dir, to: target, botIds: [env.keep.botId] });
  expect(readdirSync(join(target, 'backups')).some(f => f.startsWith('pre-migration-'))).toBe(true);
});
