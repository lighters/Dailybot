import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export interface MigrationStep {
  to: number;
  up(db: DatabaseSync): void;
}

export const productMigrations: readonly MigrationStep[] = [
  {
    to: 2,
    up(db: DatabaseSync) {
      db.exec(`
        ALTER TABLE records ADD COLUMN bot_id TEXT
          GENERATED ALWAYS AS (json_extract(data,'$.botId')) VIRTUAL;
        ALTER TABLE records ADD COLUMN status TEXT
          GENERATED ALWAYS AS (json_extract(data,'$.status')) VIRTUAL;
        ALTER TABLE records ADD COLUMN parent_task_id TEXT
          GENERATED ALWAYS AS (json_extract(data,'$.parentTaskId')) VIRTUAL;
        CREATE INDEX IF NOT EXISTS records_kind_bot ON records(kind, bot_id);
        CREATE INDEX IF NOT EXISTS records_kind_status ON records(kind, status);
        CREATE INDEX IF NOT EXISTS records_kind_parent ON records(kind, parent_task_id);
      `);
    },
  },
  {
    to: 3,
    up(db: DatabaseSync) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS events(
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT UNIQUE,
          type TEXT NOT NULL,
          bot_id TEXT,
          task_id TEXT,
          data TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS events_task ON events(task_id);
      `);
    },
  },
  {
    to: 4,
    up(db: DatabaseSync) {
      const rows = db
        .prepare("SELECT id, data FROM records WHERE kind = 'bot-library'")
        .all() as { id: string; data: string }[];
      const insertRev = db.prepare(
        "INSERT OR IGNORE INTO records(kind, id, data) VALUES('bot-library-rev', ?, ?)"
      );
      for (const row of rows) {
        try {
          const note = JSON.parse(row.data) as Record<string, unknown>;
          const noteId = String(note.id ?? row.id);
          const botId = String(note.botId ?? '');
          const revision = Number(note.revision ?? 1);
          const title = String(note.title ?? '');
          const content = String(note.content ?? '');
          const fileName =
            typeof note.fileName === 'string' ? note.fileName : undefined;
          const createdAt =
            String(note.createdAt ?? new Date().toISOString());
          const revId = `${noteId}:${revision}`;
          const revData = JSON.stringify({
            noteId,
            botId,
            revision,
            title,
            content,
            ...(fileName ? { fileName } : {}),
            createdAt,
          });
          insertRev.run(revId, revData);
        } catch {
          // ignore corrupted JSON
        }
      }
    },
  },
  {
    to: 5,
    up(db: DatabaseSync) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS capability_calls(
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          name TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_capability_calls_run
          ON capability_calls(run_id, name);
      `);
    },
  },
  {
    // Routing columns are nullable so older binaries keep reading and writing calls.
    // settings/model is kept (marked deprecated) so a rollback still finds its old values.
    to: 6,
    up(db: DatabaseSync) {
      db.exec(`
        ALTER TABLE calls ADD COLUMN model_id TEXT;
        ALTER TABLE calls ADD COLUMN tier TEXT;
        ALTER TABLE calls ADD COLUMN attempt INTEGER;
        ALTER TABLE calls ADD COLUMN fallback_reason TEXT;
        UPDATE records SET data = json_set(data, '$.deprecated', json('true'))
          WHERE kind = 'settings' AND id = 'model';
      `);
    },
  },
  {
    // A new table only: older binaries never read it, so a rollback keeps working.
    to: 7,
    up(db: DatabaseSync) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS command_runs(
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          bot_id TEXT NOT NULL,
          origin TEXT NOT NULL,
          command TEXT NOT NULL,
          cwd TEXT NOT NULL,
          reason TEXT NOT NULL,
          flagged TEXT,
          status TEXT NOT NULL,
          decided_by TEXT,
          expires_at TEXT,
          pid INTEGER,
          started_at TEXT,
          finished_at TEXT,
          exit_code INTEGER,
          signal TEXT,
          output TEXT NOT NULL DEFAULT '',
          output_truncated INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_command_runs_task ON command_runs(task_id);
        CREATE INDEX IF NOT EXISTS idx_command_runs_status ON command_runs(status);
      `);
    },
  },
  {
    to: 8,
    up(db: DatabaseSync) {
      db.exec('ALTER TABLE messages ADD COLUMN recalled_at TEXT');
    },
  },
  {
    to: 9,
    up(db: DatabaseSync) {
      db.exec('ALTER TABLE messages ADD COLUMN reaction TEXT');
    },
  },
  {
    to: 10,
    // The daily search limit counts calls by name and time before every search.
    up(db: DatabaseSync) {
      db.exec('CREATE INDEX IF NOT EXISTS idx_capability_calls_name_created ON capability_calls(name, created_at)');
    },
  },
  {
    to: 11,
    // A chat, its newest page and chat search read one assistant's messages by seq.
    up(db: DatabaseSync) {
      db.exec('CREATE INDEX IF NOT EXISTS idx_messages_bot_seq ON messages(bot_id, seq)');
    },
  },
  {
    to: 12,
    // A group's messages and their member replies are read by group. The column is generated from the record, so
    // nothing is backfilled, and an older binary that ignores it keeps reading and writing records.
    up(db: DatabaseSync) {
      db.exec(`
        ALTER TABLE records ADD COLUMN group_id TEXT
          GENERATED ALWAYS AS (json_extract(data,'$.groupId')) VIRTUAL;
        CREATE INDEX IF NOT EXISTS records_kind_group ON records(kind, group_id);
      `);
    },
  },
  {
    to: 13,
    // Scan newest first, with the index's implicit rowid breaking timestamp ties. No task bodies in the indexes.
    up(db: DatabaseSync) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_task_bot_created
          ON records(bot_id, json_extract(data, '$.createdAt')) WHERE kind='task';
        CREATE INDEX IF NOT EXISTS idx_calls_live_created ON calls(created_at) WHERE provider<>'faux';
        CREATE INDEX IF NOT EXISTS idx_task_cancel_pending ON records(kind)
          WHERE kind='task' AND json_extract(data, '$.cancellationPending')=1;
      `);
    },
  },
];

function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const h = pad(date.getHours());
  const min = pad(date.getMinutes());
  const s = pad(date.getSeconds());
  return `${y}${m}${d}${h}${min}${s}`;
}

export interface MigrateOptions {
  path: string;
  backupDir: string;
  steps?: readonly MigrationStep[];
  now?: () => Date;
}

export interface MigrationResult {
  from: number;
  to: number;
  backupPath?: string;
}

export function migrateProductStore(
  db: DatabaseSync,
  options: MigrateOptions
): MigrationResult {
  const versionRow = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const from = Number(versionRow?.user_version ?? 0);
  const steps = options.steps ?? productMigrations;
  const target = steps.length > 0 ? steps[steps.length - 1].to : from;

  if (from >= target) {
    return { from, to: from };
  }

  const stepsToApply = steps.filter(s => s.to > from).sort((a, b) => a.to - b.to);
  if (stepsToApply.length === 0) {
    return { from, to: from };
  }

  let hasRecords = false;
  try {
    const row = db.prepare('SELECT count(*) AS n FROM records').get() as { n: number } | undefined;
    hasRecords = Boolean(row && Number(row.n) > 0);
  } catch {
    hasRecords = false;
  }

  let backupPath: string | undefined;
  if (hasRecords) {
    mkdirSync(options.backupDir, { recursive: true, mode: 0o700 });
    const nowFn = options.now ?? (() => new Date());
    const ts = formatTimestamp(nowFn());
    backupPath = join(options.backupDir, `product-v${from}-${ts}.sqlite`);
    if (existsSync(backupPath)) {
      let seq = 1;
      while (existsSync(join(options.backupDir, `product-v${from}-${ts}-${seq}.sqlite`))) {
        seq++;
      }
      backupPath = join(options.backupDir, `product-v${from}-${ts}-${seq}.sqlite`);
    }
    db.prepare('VACUUM INTO ?').run(backupPath);
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const step of stepsToApply) {
      step.up(db);
      db.exec(`PRAGMA user_version = ${step.to}`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return { from, to: target, ...(backupPath ? { backupPath } : {}) };
}
