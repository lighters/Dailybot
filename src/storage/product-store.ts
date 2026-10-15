import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { ChatMessage } from '../contracts/domain.js';
import { AppError } from '../contracts/domain.js';
import { migrateProductStore, type MigrationStep } from './migrations.js';

export interface ProductStoreOptions {
  backupDir?: string;
  steps?: readonly MigrationStep[];
}

export class ProductStore {
  readonly db: DatabaseSync;

  constructor(path: string, options?: ProductStoreOptions) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,result TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,
        bot_id TEXT NOT NULL,task_id TEXT,role TEXT NOT NULL,content TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS response_per_task ON messages(task_id,role) WHERE task_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS calls(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,status TEXT NOT NULL,
        usage TEXT,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox(run_id TEXT PRIMARY KEY,task_id TEXT NOT NULL,state TEXT NOT NULL);`);
    const versionRow = this.db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
    if (Number(versionRow?.user_version ?? 0) === 0) {
      this.db.exec('PRAGMA user_version=1;');
    }
    if (!(this.db.prepare('PRAGMA table_info(calls)').all() as { name: string }[]).some(c => c.name === 'provider')) {
      this.db.exec("ALTER TABLE calls ADD COLUMN provider TEXT NOT NULL DEFAULT 'faux'");
    }
    const backupDir = options?.backupDir ?? join(dirname(path), 'backups');
    migrateProductStore(this.db, { path, backupDir, steps: options?.steps });
  }

  schemaVersion(): number {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
    return Number(row?.user_version ?? 0);
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  get<T>(kind: string, id: string): T | undefined {
    const row = this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?').get(kind, id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : undefined;
  }

  list<T>(kind: string): T[] {
    return (this.db.prepare('SELECT data FROM records WHERE kind=? ORDER BY rowid').all(kind) as { data: string }[]).map(
      r => JSON.parse(r.data) as T
    );
  }

  listWhere<T>(
    kind: string,
    where: {
      botId?: string;
      status?: readonly string[];
      parentTaskId?: string;
      limit?: number;
      order?: 'asc' | 'desc';
    } = {}
  ): T[] {
    const clauses: string[] = ['kind = ?'];
    const params: (string | number)[] = [kind];

    if (where.botId !== undefined) {
      clauses.push('bot_id = ?');
      params.push(where.botId);
    }

    if (where.status !== undefined) {
      if (where.status.length === 0) {
        return [];
      }
      const placeholders = where.status.map(() => '?').join(',');
      clauses.push(`status IN (${placeholders})`);
      params.push(...where.status);
    }

    if (where.parentTaskId !== undefined) {
      clauses.push('parent_task_id = ?');
      params.push(where.parentTaskId);
    }

    const orderDirection = where.order === 'desc' ? 'DESC' : 'ASC';
    let sql = `SELECT data FROM records WHERE ${clauses.join(' AND ')} ORDER BY rowid ${orderDirection}`;

    if (where.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(where.limit);
    }

    const rows = this.db.prepare(sql).all(...params) as { data: string }[];
    const result = rows.map(r => JSON.parse(r.data) as T);
    if (where.order === 'desc') {
      result.reverse();
    }
    return result;
  }

  put(kind: string, id: string, value: unknown) {
    this.db
      .prepare('INSERT INTO records(kind,id,data) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data')
      .run(kind, id, JSON.stringify(value));
  }

  once<T>(key: string, fingerprint: string, fn: () => T): T {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT fingerprint,result FROM requests WHERE key=?').get(key) as
        | { fingerprint: string; result: string }
        | undefined;
      if (row) {
        if (row.fingerprint !== fingerprint) throw new AppError('请求标识与内容冲突', 409);
        return JSON.parse(row.result) as T;
      }
      const result = fn();
      this.db.prepare('INSERT INTO requests VALUES(?,?,?)').run(key, fingerprint, JSON.stringify(result));
      return result;
    });
  }

  message(botId: string, role: ChatMessage['role'], content: string, taskId?: string) {
    this.db
      .prepare('INSERT OR IGNORE INTO messages(id,bot_id,task_id,role,content,created_at) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(), botId, taskId ?? null, role, content, new Date().toISOString());
  }

  chat(botId: string): ChatMessage[] {
    return (
      this.db.prepare('SELECT * FROM messages WHERE bot_id=? ORDER BY seq').all(botId) as {
        seq: number;
        id: string;
        bot_id: string;
        role: ChatMessage['role'];
        content: string;
        task_id: string | null;
        created_at: string;
      }[]
    ).map(r => ({
      seq: r.seq,
      id: r.id,
      botId: r.bot_id,
      role: r.role,
      content: r.content,
      ...(r.task_id ? { taskId: r.task_id } : {}),
      createdAt: r.created_at,
    }));
  }

  chatPage(botId: string, limit: number): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE bot_id=? ORDER BY seq DESC LIMIT ?')
      .all(botId, limit) as {
      seq: number;
      id: string;
      bot_id: string;
      role: ChatMessage['role'];
      content: string;
      task_id: string | null;
      created_at: string;
    }[];
    return rows.reverse().map(r => ({
      seq: r.seq,
      id: r.id,
      botId: r.bot_id,
      role: r.role,
      content: r.content,
      ...(r.task_id ? { taskId: r.task_id } : {}),
      createdAt: r.created_at,
    }));
  }

  calls(runId?: string): number {
    const row = runId
      ? this.db.prepare('SELECT count(*) AS n FROM calls WHERE run_id=?').get(runId)
      : this.db.prepare('SELECT count(*) AS n FROM calls').get();
    return Number((row as { n: number }).n);
  }

  close() {
    this.db.close();
  }

  liveCalls(): number {
    return Number(
      (this.db.prepare("SELECT count(*) AS n FROM calls WHERE provider<>'faux'").get() as { n: number }).n
    );
  }
}
