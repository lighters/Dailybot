import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { BotActivity, ChatMessage, LiveOutcome, TaskRecord } from '../contracts/domain.js';
import { AppError } from '../contracts/domain.js';
import { deliverableId } from '../contracts/deliverable.js';
import type { ProductEvent, ProductEventType, TaskStep } from '../contracts/events.js';
import { QUESTION_KIND } from '../contracts/questions.js';
import { GROUP_KIND, GROUP_REVISION_KIND, type GroupChat, type GroupChatRevision } from '../contracts/group-chat.js';
import { migrateProductStore, type MigrationStep } from './migrations.js';

// A batch is delivered only after commit. Subscribers can ignore unrelated changes without re-reading the event log.
type EventNotice = Pick<ProductEvent, 'type' | 'taskId' | 'data'>;
type EventListener = (events: readonly EventNotice[]) => void;

export interface ProductStoreOptions {
  backupDir?: string;
  steps?: readonly MigrationStep[];
}

export class ProductStore {
  readonly db: DatabaseSync;
  private inTransaction = false;
  private pendingEvents: EventNotice[] = [];
  private listeners = new Set<EventListener>();

  constructor(path: string, options?: ProductStoreOptions) {
    this.db = new DatabaseSync(path);
    // SQLite's lower() folds ASCII only; search folds stored text exactly as it folds the query (ＡＰＩ, Ä).
    this.db.function('fold', { deterministic: true }, (value: unknown) => String(value).toLowerCase());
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

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitListeners(events: readonly EventNotice[]) {
    for (const listener of this.listeners) {
      try {
        listener(events);
      } catch {
        // Suppress listener errors
      }
    }
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const value = fn();
      this.db.exec('COMMIT');
      this.inTransaction = false;
      if (this.pendingEvents.length) {
        const events = this.pendingEvents;
        this.pendingEvents = [];
        this.emitListeners(events);
      }
      return value;
    } catch (e) {
      this.db.exec('ROLLBACK');
      this.inTransaction = false;
      this.pendingEvents = [];
      throw e;
    }
  }

  appendEvent(input: Omit<ProductEvent, 'seq' | 'createdAt'> & { key?: string }): number | undefined {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        'INSERT OR IGNORE INTO events(key, type, bot_id, task_id, data, created_at) VALUES(?,?,?,?,?,?)'
      )
      .run(
        input.key ?? null,
        input.type,
        input.botId ?? null,
        input.taskId ?? null,
        JSON.stringify(input.data),
        now
      );
    if (res.changes === 0) {
      return undefined;
    }
    const seq = Number(res.lastInsertRowid);
    if (this.inTransaction) this.pendingEvents.push(input);
    else this.emitListeners([input]);
    return seq;
  }

  eventsAfter(after: number, limit = 500): ProductEvent[] {
    const rows = this.db
      .prepare(
        'SELECT seq, type, bot_id, task_id, data, created_at FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?'
      )
      .all(after, limit) as {
      seq: number;
      type: ProductEventType;
      bot_id: string | null;
      task_id: string | null;
      data: string;
      created_at: string;
    }[];
    return rows.map(r => ({
      seq: r.seq,
      type: r.type,
      ...(r.bot_id ? { botId: r.bot_id } : {}),
      ...(r.task_id ? { taskId: r.task_id } : {}),
      data: JSON.parse(r.data) as Record<string, unknown>,
      createdAt: r.created_at,
    }));
  }

  minEventSeq(): number {
    const row = this.db.prepare('SELECT MIN(seq) AS min_seq FROM events').get() as
      | { min_seq: number | null }
      | undefined;
    return row?.min_seq ? Number(row.min_seq) : 0;
  }

  latestEventSeq(): number {
    const row = this.db.prepare('SELECT MAX(seq) AS max_seq FROM events').get() as
      | { max_seq: number | null }
      | undefined;
    return row?.max_seq ? Number(row.max_seq) : 0;
  }

  remove(kind: string, id: string): void {
    const existing = this.get<Record<string, unknown>>(kind, id);
    this.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, id);
    // A discarded attachment changes what the next message carries, so other devices reload it like the Library.
    if ((kind === 'bot-library' || kind === 'bot-attachment') && existing) {
      const botId = typeof existing.botId === 'string' ? existing.botId : undefined;
      this.appendEvent({
        type: 'library.updated',
        botId,
        data: { id, deleted: true },
      });
    }
  }

  pruneEvents(now: Date): number {
    const cutoff = new Date(now.getTime() - 7 * 86400 * 1000).toISOString();
    const res = this.db
      .prepare(
        `DELETE FROM events WHERE created_at < ? AND seq < (
          SELECT COALESCE(MIN(seq), 0) FROM (SELECT seq FROM events ORDER BY seq DESC LIMIT 50000)
        )`
      )
      .run(cutoff);
    return Number(res.changes);
  }

  get<T>(kind: string, id: string): T | undefined {
    const row = this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?').get(kind, id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : undefined;
  }

  /** Batch a chat page's lookups, retaining input order (then child admission order) and skipping missing records. */
  listByIds<T>(kind: string, ids: readonly string[], match: 'id' | 'parentTaskId' = 'id'): T[] {
    if (!ids.length) return [];
    const key = match === 'parentTaskId' ? 'parent_task_id' : 'id';
    // json_each keeps this one bound parameter even when a long page has many hand-offs.
    const rows = this.db.prepare(`SELECT ${key} AS requested, data FROM records
      WHERE kind=? AND ${key} IN (SELECT value FROM json_each(?)) ORDER BY ${key}, rowid`)
      .iterate(kind, JSON.stringify(ids)) as Iterable<{ requested: string; data: string }>;
    const byId = new Map<string, T[]>();
    for (const { requested, data } of rows) {
      const group = byId.get(requested) ?? [];
      group.push(JSON.parse(data) as T);
      byId.set(requested, group);
    }
    return ids.flatMap(id => byId.get(id) ?? []);
  }

  list<T>(kind: string): T[] {
    return (this.db.prepare('SELECT data FROM records WHERE kind=? ORDER BY rowid').all(kind) as { data: string }[]).map(
      r => JSON.parse(r.data) as T
    );
  }

  /** Records whose id starts with `prefix`, read through the (kind, id) primary key rather than the whole kind. */
  listByIdPrefix<T>(kind: string, prefix: string): T[] {
    // The range [prefix, prefix + U+FFFF) holds exactly the ids that start with the prefix.
    const rows = this.db.prepare('SELECT data FROM records WHERE kind=? AND id >= ? AND id < ? ORDER BY id')
      .all(kind, prefix, `${prefix}\uffff`) as { data: string }[];
    return rows.map(r => JSON.parse(r.data) as T);
  }

  listWhere<T>(
    kind: string,
    where: {
      botId?: string;
      status?: readonly string[];
      parentTaskId?: string;
      groupId?: string;
      /** Only records without a parent task: a group's own messages, not its members' subtasks. */
      topLevel?: true;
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

    if (where.groupId !== undefined) {
      clauses.push('group_id = ?');
      params.push(where.groupId);
    }

    if (where.topLevel) clauses.push('parent_task_id IS NULL');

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

  /** Start with the bot's delivery index. Loading one period must not materialize the entire chat's task snapshots. */
  deliveryTasks(botId: string, routineId: string): TaskRecord[] {
    const rows = this.db.prepare(`SELECT t.data FROM records d
      JOIN records t ON t.kind='task' AND t.id=json_extract(d.data, '$.taskId')
      WHERE d.kind='deliverable' AND d.bot_id=? AND t.bot_id=? AND t.parent_task_id IS NULL
        AND (json_extract(d.data, '$.version')>1 OR json_extract(t.data, '$.routineExecution.routineId')=?)
      ORDER BY t.rowid DESC`).all(botId, botId, routineId) as { data: string }[];
    return rows.map(row => JSON.parse(row.data) as TaskRecord);
  }

  /** Walk the bot's creation-time index backwards from the selected meeting. Stop once enough usable files are found. */
  *earlierChatsWithFiles(botId: string, before: string) {
    const rows = this.db.prepare(`SELECT data FROM records
      WHERE kind='task' AND bot_id=? AND json_extract(data, '$.createdAt') < ?
        AND group_id IS NULL AND parent_task_id IS NULL AND status='succeeded'
        AND json_extract(data, '$.origin')='chat' AND json_extract(data, '$.appSource') IS NULL
        AND json_extract(data, '$.messageRecalledAt') IS NULL
        AND EXISTS (SELECT 1 FROM json_each(records.data, '$.libraryContext') note
                    WHERE json_extract(note.value, '$.attachment') = 1)
      ORDER BY json_extract(data, '$.createdAt') DESC`).iterate(botId, before);
    for (const row of rows) yield JSON.parse(row.data as string) as TaskRecord;
  }

  /** Startup backfill only needs successful tasks with no result yet, including replies predating the index. */
  tasksMissingDeliverable(): TaskRecord[] {
    const rows = this.db.prepare(`SELECT t.data FROM records t
      WHERE t.kind='task' AND t.status='succeeded' AND NOT EXISTS (
        SELECT 1 FROM records d WHERE d.kind='deliverable' AND d.id=? || t.id
      ) ORDER BY t.rowid`).iterate(deliverableId(''));
    return Array.from(rows, row => JSON.parse(row.data as string) as TaskRecord);
  }

  /** Cancellation intent can outlive the running state. Read the sparse index before resuming the dispatcher. */
  pendingCancellations(): TaskRecord[] {
    const rows = this.db.prepare(`SELECT data FROM records WHERE kind='task'
      AND json_extract(data, '$.cancellationPending')=1 ORDER BY rowid`).all();
    return rows.map(row => JSON.parse(row.data as string) as TaskRecord);
  }

  /** Which of these records belong to a group, read in one query instead of one record at a time. */
  idsWithGroup(kind: string, ids: readonly string[]): Set<string> {
    if (!ids.length) return new Set();
    const marks = ids.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT id FROM records WHERE kind = ? AND group_id IS NOT NULL AND id IN (${marks})`)
      .all(kind, ...ids) as { id: string }[];
    return new Set(rows.map(row => row.id));
  }

  put(kind: string, id: string, value: unknown) {
    this.db
      .prepare('INSERT INTO records(kind,id,data) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data')
      .run(kind, id, JSON.stringify(value));

    const val = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const botId = typeof val.botId === 'string' ? val.botId : undefined;
    const taskId = typeof val.taskId === 'string' ? val.taskId : undefined;

    if (kind === 'task') {
      this.appendEvent({
        type: 'task.updated',
        taskId: taskId ?? id,
        botId,
        data: { status: val.status, phase: val.phase },
      });
    } else if (kind === 'bot') {
      this.appendEvent({
        type: 'bot.updated',
        botId: botId ?? id,
        data: { name: val.name, status: val.status },
      });
    } else if (kind === 'goal') {
      this.appendEvent({
        type: 'goal.updated',
        botId,
        data: { goalId: id, revision: val.revision, status: val.status },
      });
    } else if (kind === 'bot-routine') {
      this.appendEvent({
        type: 'routine.updated',
        botId,
        data: { routineId: id, name: val.name, paused: val.paused, deleted: val.deleted },
      });
    } else if (kind === 'bot-library') {
      const noteId = typeof val.id === 'string' ? val.id : id;
      const revision = typeof val.revision === 'number' ? val.revision : 1;
      const rev = {
        noteId,
        botId: botId ?? '',
        revision,
        title: typeof val.title === 'string' ? val.title : '',
        content: typeof val.content === 'string' ? val.content : '',
        fileName: typeof val.fileName === 'string' ? val.fileName : undefined,
        createdAt:
          typeof val.createdAt === 'string'
            ? val.createdAt
            : new Date().toISOString(),
      };
      this.put('bot-library-rev', `${noteId}:${revision}`, rev);
      this.appendEvent({
        type: 'library.updated',
        botId,
        data: { id, title: val.title, revision: val.revision },
      });
    } else if (kind === 'bot-attachment') {
      this.appendEvent({ type: 'library.updated', botId, data: { id, attachment: true } });
    } else if (kind === 'action-proposal') {
      this.appendEvent({
        type: 'proposal.updated',
        botId,
        taskId,
        data: { status: val.status },
      });
    } else if (kind === QUESTION_KIND) {
      this.appendEvent({
        type: 'question.updated',
        botId,
        taskId,
        data: { status: val.status },
      });
    } else if (kind === 'task-step') {
      this.appendEvent({
        type: 'step.updated',
        taskId,
        data: { toolCallId: val.toolCallId, status: val.status },
      });
    } else if (kind === 'notification' || kind === 'notification-client') {
      this.appendEvent({
        type: 'notification.updated',
        botId,
        data: { id, status: val.status },
      });
    } else if (kind === GROUP_KIND) {
      const group = value as GroupChat;
      const revision: GroupChatRevision = {
        groupId: group.groupId, revision: group.revision, name: group.name, memberBotIds: [...group.memberBotIds],
        createdAt: group.updatedAt,
      };
      this.put(GROUP_REVISION_KIND, `${group.groupId}:${group.revision}`, revision);
      this.appendEvent({ type: 'group.updated', data: { groupId: group.groupId, status: group.status } });
    } else if (kind === 'settings' || kind === 'bot-capability' || (kind === 'skill' && val.status === 'archived')) {
      this.appendEvent({
        type: 'settings.updated',
        botId,
        data: { kind, id },
      });
    }
  }

  /** The stored result of a request, if it was ever admitted; reading never runs anything. */
  onceResult<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT result FROM requests WHERE key=?').get(key) as { result: string } | undefined;
    return row ? JSON.parse(row.result) as T : undefined;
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
    const messageId = randomUUID();
    this.db
      .prepare('INSERT OR IGNORE INTO messages(id,bot_id,task_id,role,content,created_at) VALUES(?,?,?,?,?,?)')
      .run(messageId, botId, taskId ?? null, role, content, new Date().toISOString());
    this.appendEvent({
      type: 'message.created',
      botId,
      taskId: taskId ?? undefined,
      data: { messageId, role },
    });
  }

  /** Keeps the first recall time, so recalling twice reports the same moment. */
  recallMessage(id: string, botId: string, taskId: string | undefined, at: string): string {
    const changed = this.db.prepare('UPDATE messages SET recalled_at=? WHERE id=? AND recalled_at IS NULL').run(at, id);
    if (Number(changed.changes) > 0) this.appendEvent({ type: 'message.recalled', botId, taskId, data: { messageId: id } });
    const row = this.db.prepare('SELECT recalled_at FROM messages WHERE id=?').get(id) as { recalled_at: string };
    return row.recalled_at;
  }

  /** 表情回应 replaces the message's one reaction; null clears it. */
  reactToMessage(id: string, botId: string, taskId: string | undefined, emoji: string | null) {
    this.db.prepare('UPDATE messages SET reaction=? WHERE id=?').run(emoji, id);
    this.appendEvent({ type: 'message.reacted', botId, taskId, data: { messageId: id, emoji } });
  }

  messageById(id: string): ChatMessage | undefined {
    const row = this.db.prepare('SELECT * FROM messages WHERE id=?').get(id) as MessageRow | undefined;
    return row && chatMessage(row);
  }

  /**
   * Earlier chat for search_conversations, filtered here so a long chat is never loaded whole: one assistant, no
   * system lines, nothing recalled (nor the rest of a recalled request), newest first. Terms are already folded
   * with toLowerCase and match as plain text, so % and _ are not wildcards.
   */
  searchMessages(botId: string, filter: {
    before: { seq: number } | { createdAt: string };
    excludeTaskId: string;
    terms: string[];
    from?: string;
    to?: string;
    limit: number;
  }): { messages: ChatMessage[]; total: number } {
    const where = [
      'bot_id = ?', "role != 'system'", 'recalled_at IS NULL',
      `(task_id IS NULL OR (task_id != ? AND task_id NOT IN (
        SELECT task_id FROM messages WHERE bot_id = ? AND recalled_at IS NOT NULL AND task_id IS NOT NULL)))`,
      'seq' in filter.before ? 'seq < ?' : 'created_at < ?',
      ...(filter.from ? ['created_at >= ?'] : []),
      ...(filter.to ? ['created_at < ?'] : []),
      ...filter.terms.map(() => 'instr(fold(content), ?) > 0'),
    ].join(' AND ');
    const params = [
      botId, filter.excludeTaskId, botId,
      'seq' in filter.before ? filter.before.seq : filter.before.createdAt,
      ...(filter.from ? [filter.from] : []),
      ...(filter.to ? [filter.to] : []),
      ...filter.terms,
    ];
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE ${where}`).get(...params) as { n: number };
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE ${where} ORDER BY seq DESC LIMIT ?`)
      .all(...params, filter.limit) as MessageRow[];
    return { messages: rows.map(chatMessage), total: Number(n) };
  }

  /** A task's own messages in one role, read through the (task_id, role) index instead of the whole chat. */
  taskMessageIds(taskId: string, role: 'user' | 'assistant'): string[] {
    const rows = this.db.prepare('SELECT id FROM messages WHERE task_id = ? AND role = ? ORDER BY seq').all(taskId, role);
    return (rows as { id: string }[]).map(row => row.id);
  }

  /** Where a request's own message sits in its chat; undefined once it was recalled. */
  requestSeq(taskId: string): number | undefined {
    const row = this.db
      .prepare("SELECT seq FROM messages WHERE task_id = ? AND role = 'user' AND recalled_at IS NULL")
      .get(taskId) as { seq: number } | undefined;
    return row?.seq;
  }

  chat(botId: string): ChatMessage[] {
    return (this.db.prepare('SELECT * FROM messages WHERE bot_id=? ORDER BY seq').all(botId) as MessageRow[]).map(chatMessage);
  }

  survivingMessages(botId: string, ids: string[]): Set<string> {
    const rows = this.db.prepare(`
      SELECT m.id FROM messages m WHERE m.bot_id=? AND m.id IN (SELECT value FROM json_each(?))
      AND m.recalled_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM messages r WHERE r.task_id=m.task_id AND r.bot_id=m.bot_id AND r.recalled_at IS NOT NULL
      )
    `).all(botId, JSON.stringify(ids)) as { id: string }[];
    return new Set(rows.map(row => row.id));
  }

  /** SQL bounds the rows before crossing into JS. The summary and the chat use the same recall boundary. */
  contextWindow(botId: string, afterSeq: number, limit: number, order: 'earliest' | 'latest'): ChatMessage[] {
    const rows = this.db.prepare(`
      SELECT m.* FROM messages m
      WHERE m.bot_id = ? AND m.seq > ? AND m.role IN ('user', 'assistant') AND m.recalled_at IS NULL
        AND (m.task_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM messages r WHERE r.bot_id = m.bot_id AND r.task_id = m.task_id AND r.recalled_at IS NOT NULL
        ))
      ORDER BY m.seq ${order === 'earliest' ? 'ASC' : 'DESC'} LIMIT ?
    `).all(botId, afterSeq, limit) as MessageRow[];
    return (order === 'latest' ? rows.reverse() : rows).map(chatMessage);
  }

  chatPage(botId: string, limit: number): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE bot_id=? ORDER BY seq DESC LIMIT ?')
      .all(botId, limit) as MessageRow[];
    return rows.reverse().map(chatMessage);
  }

  /** Read one chat's requested timelines in visit order. Seek each task and its steps by the (kind, id) primary key. */
  chatSteps(botId: string, taskIds: readonly string[]): TaskStep[] {
    // Suppress the source link after recall, even if an in-flight read finished after that recall.
    const rows = this.db.prepare(`SELECT CASE
        WHEN json_type(step.data, '$.appRead') IS NOT NULL AND json_extract(task.data, '$.messageRecalledAt') IS NOT NULL
        THEN json_remove(step.data, '$.appRead') ELSE step.data END AS data
      FROM json_each(?) requested
      CROSS JOIN records task CROSS JOIN records step
      WHERE task.kind='task' AND task.id=requested.value AND task.bot_id=? AND task.group_id IS NULL
        AND step.kind='task-step' AND step.id >= task.id || ':' AND step.id < task.id || ':\uffff'
        AND json_extract(step.data, '$.taskId')=task.id
      ORDER BY requested.key, json_extract(step.data, '$.startedAt'), step.id`)
      .all(JSON.stringify([...new Set(taskIds)]), botId) as { data: string }[];
    return rows.map(row => JSON.parse(row.data) as TaskStep);
  }

  /** The addresses (asked and landed on) of the pages this task read with web_fetch; only a successful read is recorded. */
  fetchedPages(botId: string, taskId: string): { url: string; finalUrl: string }[] {
    return this.db.prepare(`SELECT json_extract(data, '$.url') AS url, json_extract(data, '$.finalUrl') AS finalUrl
      FROM records WHERE kind='web-evidence' AND bot_id=? AND json_extract(data, '$.taskId')=?`)
      .all(botId, taskId) as { url: string; finalUrl: string }[];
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

  /** Latest or specified task for Responsibility, excluding summaries and recalled requests in either case. */
  taskForResponsibility(botId: string, taskId?: string): TaskRecord | undefined {
    const key = taskId === undefined ? [] : [taskId];
    const row = this.db.prepare(`SELECT data FROM records WHERE kind='task' AND bot_id=?
      ${key.length ? 'AND id=?' : ''}
      AND json_extract(data, '$.origin') IS NOT 'summary'
      AND coalesce(json_extract(data, '$.messageRecalledAt'), '')=''
      ORDER BY json_extract(data, '$.createdAt') DESC, rowid DESC LIMIT 1`).get(botId, ...key) as { data: string } | undefined;
    return row && JSON.parse(row.data) as TaskRecord;
  }

  botActivity(): Record<string, BotActivity> {
    const activity: Record<string, BotActivity> = {};
    // Enumerate bot ids in the index, then open just the newest task per bot. Restores can change rowids, so
    // only use them to break ties in creation time.
    const latest = this.db
      .prepare(`SELECT t.bot_id, t.status, json_extract(t.data, '$.routineResult') IS NOT NULL AS saved
        FROM (SELECT DISTINCT bot_id FROM records WHERE kind='task') b
        JOIN records t ON t.rowid = (
          SELECT rowid FROM records WHERE kind='task' AND bot_id IS b.bot_id
          ORDER BY json_extract(data, '$.createdAt') DESC, rowid DESC LIMIT 1
        )`)
      .all() as { bot_id: string; status: string; saved: number }[];
    // Sorting only active work lets SQLite seek by status. Each bot's first row is its oldest running task, else oldest queued.
    const active = this.db
      .prepare(`SELECT bot_id, id, status, json_extract(data, '$.prompt') AS prompt, json_extract(data, '$.createdAt') AS created_at
        FROM records WHERE kind='task' AND status IN ('queued','running')
        ORDER BY status = 'running' DESC, created_at ASC, rowid ASC`)
      .all() as { bot_id: string; id: string; status: 'queued' | 'running'; prompt: string | null; created_at: string }[];
    const stepsOf = this.db.prepare(`SELECT json_extract(data, '$.label') AS label, status FROM records
      WHERE kind='task-step' AND id >= ? AND id < ? ORDER BY json_extract(data, '$.startedAt') ASC`);
    // A saved plan whose chat reply failed is not a failed task: the operation itself went through.
    for (const row of latest) activity[row.bot_id] = { running: 0, lastFailed: row.status === 'failed' && !row.saved };
    for (const row of active) {
      const bot = activity[row.bot_id] ??= { running: 0, lastFailed: false };
      bot.running++;
      if (bot.current) continue;
      // A key range, unlike LIKE, is served by the (kind, id) primary key (see listByIdPrefix).
      const steps = stepsOf.all(`${row.id}:`, `${row.id}:\uffff`) as { label: string; status: string }[];
      // The step still running, else the last one that finished: the same reading as the chat's step list.
      const step = (steps.find(s => s.status === 'running') ?? steps.at(-1))?.label;
      bot.current = {
        taskId: row.id, status: row.status, prompt: row.prompt ?? '', createdAt: row.created_at, ...(step ? { step } : {}),
      };
    }
    return activity;
  }

  lastLiveOutcome(): LiveOutcome | undefined {
    // Only runs from the user's conversations describe whether replies work: routines and summaries run in the
    // background, and a task the user stopped did not fail. Each run id is its task id.
    // The newest qualifying call is also the last live call of its run, including when a tool used several requests.
    const last = this.db
      .prepare(`SELECT calls.status, calls.created_at, calls.fallback_reason,
          task.status AS task_status, json_extract(task.data, '$.modelFailure.kind') AS failure
        FROM calls
        JOIN records task ON task.kind='task' AND task.id=calls.run_id
        WHERE calls.provider<>'faux'
          AND coalesce(json_extract(task.data, '$.origin'), 'chat') NOT IN ('routine', 'summary')
          AND task.status <> 'cancelled'
        ORDER BY calls.created_at DESC, calls.rowid DESC LIMIT 1`)
      .get() as {
        status: string; created_at: string; fallback_reason: string | null; task_status: string; failure: string | null;
      } | undefined;
    if (!last) return undefined;
    // A successful request may only have asked for a tool. The task can still be working, or have failed later.
    if (last.status === 'done') {
      if (last.task_status === 'failed') {
        return last.failure ? { state: 'failed', at: last.created_at, reason: last.failure } : { state: 'failed', at: last.created_at };
      }
      return { state: last.task_status === 'succeeded' ? 'ok' : 'pending', at: last.created_at };
    }
    if (last.status === 'reserved') return { state: 'pending', at: last.created_at };
    return last.fallback_reason
      ? { state: 'failed', at: last.created_at, reason: last.fallback_reason }
      : { state: 'failed', at: last.created_at };
  }

  liveCalls(): number {
    return Number(
      (this.db.prepare("SELECT count(*) AS n FROM calls WHERE provider<>'faux'").get() as { n: number }).n
    );
  }
}

type MessageRow = {
  seq: number;
  id: string;
  bot_id: string;
  role: ChatMessage['role'];
  content: string;
  task_id: string | null;
  created_at: string;
  recalled_at: string | null;
  reaction: string | null;
};

// A recalled message keeps its row (its task still holds the request) but never hands its text out again.
function chatMessage(r: MessageRow): ChatMessage {
  return {
    seq: r.seq,
    id: r.id,
    botId: r.bot_id,
    role: r.role,
    content: r.recalled_at ? '' : r.content,
    ...(r.task_id ? { taskId: r.task_id } : {}),
    createdAt: r.created_at,
    ...(r.recalled_at ? { recalledAt: r.recalled_at } : {}),
    ...(r.reaction ? { reaction: r.reaction } : {}),
  };
}
