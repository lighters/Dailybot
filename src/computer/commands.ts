import type { ProductStore } from '../storage/product-store.js';

export type CommandStatus =
  | 'pending_approval'
  | 'approved'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'timed_out'
  | 'cancelled'
  | 'outcome_unknown'
  | 'denied'
  | 'expired';
export type CommandOrigin = 'chat' | 'delegation' | 'routine';

export const TERMINAL_STATUSES: readonly CommandStatus[] = [
  'succeeded',
  'failed',
  'timed_out',
  'cancelled',
  'outcome_unknown',
  'denied',
  'expired',
];

export interface CommandRun {
  id: string;
  taskId: string;
  runId: string;
  botId: string;
  origin: CommandOrigin;
  command: string;
  cwd: string;
  reason: string;
  flagged?: string;
  status: CommandStatus;
  decidedBy?: 'auto' | 'user';
  expiresAt?: string;
  pid?: number;
  startedAt?: string;
  finishedAt?: string;
  exitCode?: number;
  signal?: string;
  output: string;
  outputTruncated: boolean;
  createdAt: string;
  updatedAt: string;
}

type Patch = Partial<Pick<CommandRun, 'decidedBy' | 'pid' | 'startedAt' | 'finishedAt' | 'exitCode' | 'signal' | 'output'
  | 'outputTruncated'>>;

const COLUMNS: Record<keyof Patch, string> = {
  decidedBy: 'decided_by',
  pid: 'pid',
  startedAt: 'started_at',
  finishedAt: 'finished_at',
  exitCode: 'exit_code',
  signal: 'signal',
  output: 'output',
  outputTruncated: 'output_truncated',
};

type Row = Record<string, string | number | null>;

function optional<T>(value: T | null): T | undefined {
  return value === null ? undefined : value;
}

function fromRow(row: Row): CommandRun {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    runId: String(row.run_id),
    botId: String(row.bot_id),
    origin: String(row.origin) as CommandOrigin,
    command: String(row.command),
    cwd: String(row.cwd),
    reason: String(row.reason),
    flagged: optional(row.flagged as string | null),
    status: String(row.status) as CommandStatus,
    decidedBy: optional(row.decided_by as 'auto' | 'user' | null),
    expiresAt: optional(row.expires_at as string | null),
    pid: optional(row.pid as number | null),
    startedAt: optional(row.started_at as string | null),
    finishedAt: optional(row.finished_at as string | null),
    exitCode: optional(row.exit_code as number | null),
    signal: optional(row.signal as string | null),
    output: String(row.output),
    outputTruncated: Number(row.output_truncated) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function column(value: unknown): string | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return typeof value === 'number' ? value : String(value);
}

/** The audit table: one row per tool call, changed only along the allowed status transitions. */
export class CommandStore {
  constructor(private readonly store: ProductStore) {}

  get(id: string): CommandRun | undefined {
    const row = this.store.db.prepare('SELECT * FROM command_runs WHERE id = ?').get(id) as Row | undefined;
    return row ? fromRow(row) : undefined;
  }

  listForTask(taskId: string): CommandRun[] {
    const rows = this.store.db.prepare('SELECT * FROM command_runs WHERE task_id = ? ORDER BY created_at, rowid').all(taskId);
    return (rows as Row[]).map(fromRow);
  }

  listForTasks(taskIds: readonly string[]): CommandRun[] {
    if (!taskIds.length) return [];
    // Keep the caller's task order and the same per-task order as listForTask. Drive the lookup from the page of ids.
    const rows = this.store.db.prepare(`SELECT c.* FROM json_each(?) ids
      CROSS JOIN command_runs c ON c.task_id=ids.value ORDER BY ids.key, c.created_at, c.rowid`).all(JSON.stringify(taskIds));
    return (rows as Row[]).map(fromRow);
  }

  recent(limit: number): CommandRun[] {
    const rows = this.store.db.prepare('SELECT * FROM command_runs ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit);
    return (rows as Row[]).map(fromRow);
  }

  withStatus(statuses: readonly CommandStatus[]): CommandRun[] {
    const marks = statuses.map(() => '?').join(',');
    const rows = this.store.db.prepare(`SELECT * FROM command_runs WHERE status IN (${marks})`).all(...statuses);
    return (rows as Row[]).map(fromRow);
  }

  /**
   * Cards still waiting for the user at `now`. A row past its deadline can stay pending_approval while the Mac sleeps
   * (timers pause), so the deadline decides; ISO timestamps in UTC compare as text.
   */
  waiting(now: Date): CommandRun[] {
    const rows = this.store.db
      .prepare("SELECT * FROM command_runs WHERE status = 'pending_approval' AND (expires_at IS NULL OR expires_at > ?)")
      .all(now.toISOString());
    return (rows as Row[]).map(fromRow);
  }

  /** Inserts the row unless the id already exists, and returns what the table holds. */
  insertOnce(run: CommandRun): CommandRun {
    this.store.db
      .prepare(
        `INSERT OR IGNORE INTO command_runs(id, task_id, run_id, bot_id, origin, command, cwd, reason, flagged, status,
          decided_by, expires_at, output, output_truncated, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.taskId,
        run.runId,
        run.botId,
        run.origin,
        run.command,
        run.cwd,
        run.reason,
        column(run.flagged),
        run.status,
        column(run.decidedBy),
        column(run.expiresAt),
        run.output,
        column(run.outputTruncated),
        run.createdAt,
        run.updatedAt
      );
    return this.get(run.id) as CommandRun;
  }

  /** Moves a row from one of `from` to `to`; false when another writer moved it first. */
  transition(id: string, from: readonly CommandStatus[], to: CommandStatus, patch: Patch = {}): boolean {
    const entries = Object.entries(patch) as [keyof Patch, unknown][];
    const sets = ['status = ?', 'updated_at = ?', ...entries.map(([key]) => `${COLUMNS[key]} = ?`)].join(', ');
    const marks = from.map(() => '?').join(',');
    const result = this.store.db
      .prepare(`UPDATE command_runs SET ${sets} WHERE id = ? AND status IN (${marks})`)
      .run(to, new Date().toISOString(), ...entries.map(([, value]) => column(value)), id, ...from);
    return Number(result.changes) === 1;
  }

  setOutput(id: string, output: string, truncated: boolean) {
    this.store.db
      .prepare("UPDATE command_runs SET output = ?, output_truncated = ? WHERE id = ? AND status = 'running'")
      .run(output, truncated ? 1 : 0, id);
  }
}
