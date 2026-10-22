import { fork } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { migrateProductStore, productMigrations } from '../src/storage/migrations.js';
import { ProductStore } from '../src/storage/product-store.js';
import { WORKER_MESSAGE_TIMEOUT_MS } from '../scripts/worker-deadline.js';

let dir: string;
let dbPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-migration-'));
  dbPath = join(dir, 'product.sqlite');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function createV1Database(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(kind,id));
    CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,result TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,
      bot_id TEXT NOT NULL,task_id TEXT,role TEXT NOT NULL,content TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS response_per_task ON messages(task_id,role) WHERE task_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,status TEXT NOT NULL,
      usage TEXT,created_at TEXT NOT NULL,provider TEXT NOT NULL DEFAULT 'faux');
    CREATE TABLE IF NOT EXISTS outbox(run_id TEXT PRIMARY KEY,task_id TEXT NOT NULL,state TEXT NOT NULL);
    PRAGMA user_version=1;`);

  // Insert 3 tasks
  const insertRecord = db.prepare('INSERT INTO records VALUES(?,?,?)');
  insertRecord.run('task', 't1', JSON.stringify({ taskId: 't1', botId: 'b1', status: 'queued', prompt: '任务1' }));
  insertRecord.run('task', 't2', JSON.stringify({ taskId: 't2', botId: 'b1', status: 'running', prompt: '任务2' }));
  insertRecord.run('task', 't3', JSON.stringify({ taskId: 't3', botId: 'b2', status: 'succeeded', prompt: '任务3' }));

  // Insert 2 bots
  insertRecord.run('bot', 'b1', JSON.stringify({ botId: 'b1', name: 'Bot 1' }));
  insertRecord.run('bot', 'b2', JSON.stringify({ botId: 'b2', name: 'Bot 2' }));

  // Insert 5 messages
  const insertMessage = db.prepare(
    'INSERT INTO messages(id,bot_id,task_id,role,content,created_at) VALUES(?,?,?,?,?,?)'
  );
  for (let i = 1; i <= 5; i++) {
    insertMessage.run(`m${i}`, 'b1', i <= 3 ? `t${i}` : null, 'user', `消息${i}`, new Date().toISOString());
  }

  db.close();
}

test('v1 store migrates to latest with a backup and keeps every record', () => {
  createV1Database(dbPath);
  const store = new ProductStore(dbPath);

  expect(store.schemaVersion()).toBe(productMigrations.at(-1)!.to);
  const backups = readdirSync(join(dir, 'backups')).filter(f => f.startsWith('product-v1-'));
  expect(backups).toHaveLength(1);

  expect(store.list('task')).toHaveLength(3);
  const activeTasks = store.listWhere<{ taskId: string }>('task', { status: ['queued', 'running'] });
  expect(activeTasks.map(t => t.taskId)).toEqual(['t1', 't2']);

  store.close();
});

test('fresh store is created at latest version without a backup', () => {
  const store = new ProductStore(dbPath);
  expect(store.schemaVersion()).toBe(productMigrations.at(-1)!.to);
  expect(existsSync(join(dir, 'backups'))).toBe(false);
  store.close();
});

test('failing step rolls back and leaves the v1 file readable', () => {
  createV1Database(dbPath);
  const db = new DatabaseSync(dbPath);

  const backupDir = join(dir, 'backups');
  expect(() =>
    migrateProductStore(db, {
      path: dbPath,
      backupDir,
      steps: [
        {
          to: 2,
          up() {
            throw new Error('boom');
          },
        },
      ],
    })
  ).toThrow('boom');

  const version = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  expect(version).toBe(1);

  const tasks = db.prepare("SELECT count(*) as n FROM records WHERE kind='task'").get() as { n: number };
  expect(Number(tasks.n)).toBe(3);

  db.close();
});

test('migrated store accepts legacy positional inserts', () => {
  createV1Database(dbPath);
  const store = new ProductStore(dbPath);

  store.db
    .prepare('INSERT INTO records VALUES(?,?,?)')
    .run('task', 't4', JSON.stringify({ taskId: 't4', botId: 'b1', status: 'queued', prompt: '位置插入' }));

  const readBack = store.get<{ taskId: string; prompt: string }>('task', 't4');
  expect(readBack?.prompt).toBe('位置插入');

  const queued = store.listWhere<{ taskId: string }>('task', { status: ['queued'] });
  expect(queued.map(t => t.taskId)).toContain('t4');

  store.close();
});

test('v5 store gains routing columns and keeps settings/model readable', () => {
  createV1Database(dbPath);
  const legacy = new DatabaseSync(dbPath);
  const legacyModel = { mode: 'live', providerId: 'openai', modelId: 'gpt-6.1-sol' };
  legacy.prepare('INSERT INTO records VALUES(?,?,?)').run('settings', 'model', JSON.stringify(legacyModel));
  migrateProductStore(legacy, {
    path: dbPath,
    backupDir: join(dir, 'pre-backups'),
    steps: productMigrations.filter(step => step.to <= 5),
  });
  expect(Number((legacy.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(5);
  legacy.close();

  const store = new ProductStore(dbPath);
  const columns = (store.db.prepare('PRAGMA table_info(calls)').all() as { name: string }[]).map(c => c.name);
  expect(columns).toEqual(expect.arrayContaining(['model_id', 'tier', 'attempt', 'fallback_reason']));
  expect(store.get('settings', 'model')).toEqual({ ...legacyModel, deprecated: true });

  store.db
    .prepare('INSERT INTO calls(id,run_id,status,usage,created_at,provider) VALUES(?,?,?,?,?,?)')
    .run('c1', 'r1', 'succeeded', null, new Date().toISOString(), 'openai');
  const row = store.db.prepare('SELECT model_id, tier, attempt, fallback_reason FROM calls WHERE id=?').get('c1');
  expect(row).toEqual({ model_id: null, tier: null, attempt: null, fallback_reason: null });
  store.close();
});

test(
  'SIGKILL during migration leaves either v1 or latest, never partial',
  async () => {
    createV1Database(dbPath);

    const workerPath = fileURLToPath(new URL('../scripts/migration-worker.ts', import.meta.url));
    const child = fork(workerPath, [dir], {
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });

    await new Promise<void>((resolve, reject) => {
      let received = false;
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('Migration worker timeout waiting for in-step'));
      }, WORKER_MESSAGE_TIMEOUT_MS);

      child.on('message', (msg: unknown) => {
        if (typeof msg === 'object' && msg !== null && 'event' in msg && msg.event === 'in-step') {
          received = true;
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('error', e => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('exit', code => {
        clearTimeout(timer);
        if (!received) reject(new Error(`Worker exited with code ${code} before in-step`));
      });
    });

    child.kill('SIGKILL');
    await new Promise<void>(resolve => child.once('exit', () => resolve()));

    // Reopen store. It must recover cleanly to either 1 or latest, with all 3 tasks preserved.
    const store = new ProductStore(dbPath);
    expect([1, productMigrations.at(-1)!.to]).toContain(store.schemaVersion());
    expect(store.list('task')).toHaveLength(3);
    store.close();
  },
  20000
);
