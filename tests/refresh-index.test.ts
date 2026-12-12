import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { migrateProductStore, productMigrations } from '../src/storage/migrations.js';
import { ProductStore } from '../src/storage/product-store.js';

const before = productMigrations.filter(step => step.to <= 12);
const at = '2026-10-21T08:00:00.000Z';
let dir: string;
let path: string;
let store: ProductStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-refresh-index-'));
  path = join(dir, 'product.sqlite');
  store = new ProductStore(path, { steps: before });
});
afterEach(() => {
  if (store.db.isOpen) store.close();
  rmSync(dir, { recursive: true, force: true });
});

function write(id: string, status: string) {
  store.put('task', id, { taskId: id, botId: 'bot', status, createdAt: at });
  store.db.prepare('INSERT INTO calls(id,run_id,status,created_at,provider) VALUES(?,?,?,?,?)').run(id, id, 'done', at, 'fixture');
}

test('v12 upgrade keeps a readable backup and maintains the indexes across writes by the previous version', () => {
  write('a', 'failed');
  store.put('task', 'pending', { taskId: 'pending', botId: 'other', status: 'cancelled', cancellationPending: true });
  store.close();
  store = new ProductStore(path);
  expect(store.schemaVersion()).toBe(productMigrations.at(-1)!.to);
  expect(store.botActivity().bot.lastFailed).toBe(true);
  expect(store.lastLiveOutcome()).toEqual({ at, state: 'failed' });
  expect(store.pendingCancellations().map(task => task.taskId)).toEqual(['pending']);
  const backupDir = join(dir, 'backups');
  const files = readdirSync(backupDir);
  expect(files).toEqual([expect.stringMatching(/^product-v12-/u)]);
  store.close();
  store = new ProductStore(join(backupDir, files[0]), { steps: before });
  expect(store.schemaVersion()).toBe(12);
  expect(store.calls()).toBe(1);
  expect(store.get('task', 'a')).toMatchObject({ status: 'failed' });
  store.close();
  store = new ProductStore(path, { steps: before });
  write('b', 'succeeded');
  store.put('task', 'pending', { taskId: 'pending', botId: 'other', status: 'cancelled', cancellationPending: false });
  store.close();
  store = new ProductStore(path);
  expect(store.botActivity().bot.lastFailed).toBe(false);
  expect(store.lastLiveOutcome()).toEqual({ at, state: 'ok' });
  expect(store.calls()).toBe(2);
  expect(store.pendingCancellations()).toEqual([]);
  expect(readdirSync(backupDir)).toEqual(files);
});

test('failed index migration rolls back every index and keeps v12 writable', () => {
  write('original', 'succeeded');
  const step = productMigrations.find(migration => migration.to === 13)!;
  const indexes = () => store.db.prepare("SELECT name FROM sqlite_master WHERE type='index' ORDER BY name").all();
  const original = indexes();
  expect(() => migrateProductStore(store.db, {
    path, backupDir: join(dir, 'backups'),
    steps: [{ to: step.to, up(db) { step.up(db); throw new Error('interrupted'); } }],
  })).toThrow('interrupted');
  expect(indexes()).toEqual(original);
  expect(store.schemaVersion()).toBe(12);
  write('next', 'failed');
  expect(store.calls()).toBe(2);
});

test('refresh reads the latest task per bot and latest live call from indexes, and only sorts active work', () => {
  write('old', 'failed');
  store.close();
  store = new ProductStore(path);
  const queries = vi.spyOn(store.db, 'prepare');
  store.botActivity();
  store.lastLiveOutcome();
  store.pendingCancellations();
  store.taskForResponsibility('bot');
  const statements = queries.mock.calls.map(([sql]) => sql);
  queries.mockRestore();
  const plans = statements.map(sql => store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map(row => row.detail).join('\n'));
  expect(plans.some(plan => plan.includes('records_kind_status'))).toBe(true);
  const newest = plans.filter(text => text.includes('idx_task_bot_created'));
  expect(newest).toHaveLength(2);
  expect(newest.join('\n')).not.toContain('TEMP B-TREE');
  for (const index of ['idx_calls_live_created', 'idx_task_cancel_pending']) {
    const plan = plans.find(text => text.includes(index));
    expect(plan).toBeDefined();
    expect(plan).not.toContain('TEMP B-TREE');
  }
});
