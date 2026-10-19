import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError, type BotDefinition, type BotMemory, type TaskRecord } from '../contracts/domain.js';
import type { Deliverable } from '../contracts/deliverable.js';
import type { BotRoutine, LibraryNote } from '../bots/workspace.js';
import { BotService } from '../bots/service.js';
import { ProductStore } from '../storage/product-store.js';
import { tryAcquireHostLock } from './host-lock.js';

const FINISHED: readonly string[] = ['succeeded', 'failed', 'cancelled'];
const TARGET_LOCKED = '目标目录正在被另一个宿主使用，请先停止它';
const SAME_DIRECTORY = '来源目录与目标目录相同';
const SOURCE_MISSING = '来源目录没有 product.sqlite';

export interface SourceBotListing {
  botId: string; name: string; purpose: string; isMain: boolean; status: string; createdAt: string;
  messages: number; tasks: number; unfinishedTasks: number; routines: number; notes: number; memories: number; results: number;
}
export interface MigrationOptions {
  from: string; to: string; botIds: string[]; dryRun?: boolean; withBudget?: boolean; withCredentials?: boolean;
}
type Counts = { messages: number; tasks: number; notes: number; routines: number; memories: number; results: number };
export interface MigratedBot { from: string; to: string; name: string; counts: Counts; skippedTasks: number }
export interface MigrationResult { manifestPath?: string; migrated: MigratedBot[]; skipped: { botId: string; reason: string }[] }
type MigratedDefinition = BotDefinition & { migratedFrom?: { dir: string; botId: string; at: string } };
type SourceMessage = { id: string; task_id: string | null; role: string; content: string; created_at: string };

/** Read-only view of another environment's product database; nothing here writes to it. */
class SourceEnvironment {
  private db: DatabaseSync;
  constructor(readonly dir: string) {
    const path = join(dir, 'product.sqlite');
    if (!existsSync(path)) throw new AppError(SOURCE_MISSING, 404);
    this.db = new DatabaseSync(path, { readOnly: true });
  }
  records<T>(kind: string): T[] {
    return (this.db.prepare('SELECT data FROM records WHERE kind=?').all(kind) as { data: string }[]).map(row => JSON.parse(row.data) as T);
  }
  record<T>(kind: string, id: string): T | undefined {
    const row = this.db.prepare('SELECT data FROM records WHERE kind=? AND id=?').get(kind, id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : undefined;
  }
  messages(botId: string): SourceMessage[] {
    return this.db
      .prepare('SELECT id, task_id, role, content, created_at FROM messages WHERE bot_id=? ORDER BY seq')
      .all(botId) as SourceMessage[];
  }
  close() { this.db.close(); }
}

function ofBot<T extends { botId: string }>(records: T[], botId: string): T[] {
  return records.filter(record => record.botId === botId);
}

export function listSourceBots(from: string): SourceBotListing[] {
  const source = new SourceEnvironment(resolve(from));
  try {
    const tasks = source.records<TaskRecord>('task');
    const routines = source.records<BotRoutine>('bot-routine').filter(r => !r.deleted);
    const notes = source.records<LibraryNote>('bot-library');
    const memories = source.records<BotMemory>('bot-memory');
    const results = source.records<Deliverable>('deliverable');
    return source.records<BotDefinition>('bot').map(bot => {
      const own = ofBot(tasks, bot.botId).filter(t => t.origin !== 'summary');
      const finished = new Set(own.filter(t => FINISHED.includes(t.status)).map(t => t.taskId));
      return {
        botId: bot.botId, name: bot.name, purpose: bot.purpose, isMain: bot.isMain, status: bot.status, createdAt: bot.createdAt,
        messages: source.messages(bot.botId).length,
        tasks: own.length,
        unfinishedTasks: own.filter(t => !FINISHED.includes(t.status)).length,
        routines: ofBot(routines, bot.botId).length,
        notes: ofBot(notes, bot.botId).length,
        memories: ofBot(memories, bot.botId).length,
        results: ofBot(results, bot.botId).filter(d => finished.has(d.taskId)).length,
      };
    });
  } finally {
    source.close();
  }
}

/** Source Bot ids already present in the target, by the name they were given there. */
function migratedIds(to: string): Map<string, string> {
  const db = new DatabaseSync(join(to, 'product.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare("SELECT data FROM records WHERE kind='bot'").all() as { data: string }[];
    const bots = rows.map(row => JSON.parse(row.data) as MigratedDefinition);
    return new Map(bots.flatMap(b => (b.migratedFrom ? [[b.migratedFrom.botId, b.name] as const] : [])));
  } finally {
    db.close();
  }
}

function backupTarget(to: string, stamp: string) {
  const path = join(to, 'product.sqlite');
  if (!existsSync(path)) return;
  const backups = join(to, 'backups');
  mkdirSync(backups, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.prepare('VACUUM INTO ?').run(join(backups, `pre-migration-${stamp}.sqlite`));
  } finally {
    db.close();
  }
}

/**
 * Copies chosen Bots from one environment into another. Ids of tasks, notes, plans, memories and results are kept
 * (they are UUIDs, and the result / plan / memory links point at them); only the Bot id is new. Unfinished tasks,
 * request ledgers, pending attachments, proposals and conversation summaries (their message cursor would not survive
 * the copy; the target rebuilds them) stay behind. Plans arrive paused. A Bot whose ids already exist in the target is
 * refused rather than merged.
 */
export function migrateBots(options: MigrationOptions): MigrationResult {
  const from = resolve(options.from);
  const to = resolve(options.to);
  if (from === to) throw new AppError(SAME_DIRECTORY);
  const source = new SourceEnvironment(from);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const result: MigrationResult = { migrated: [], skipped: [] };
  try {
    const sourceBots = source.records<BotDefinition>('bot');
    const chosen = options.botIds.map(id => {
      const bot = sourceBots.find(b => b.botId === id);
      if (!bot) result.skipped.push({ botId: id, reason: '来源中没有这个助手' });
      else if (bot.isMain) result.skipped.push({ botId: id, reason: '主助手不迁移，目标环境有自己的主助手' });
      return bot && !bot.isMain ? bot : undefined;
    }).filter((bot): bot is BotDefinition => bot !== undefined);
    // Each kind is read once for all chosen Bots, not once per Bot.
    const all = {
      tasks: source.records<TaskRecord>('task'),
      notes: source.records<LibraryNote>('bot-library'),
      revisions: source.records<{ botId: string; noteId: string; revision: number }>('bot-library-rev'),
      routines: source.records<BotRoutine>('bot-routine').filter(r => !r.deleted),
      memories: source.records<BotMemory>('bot-memory'),
      results: source.records<Deliverable>('deliverable'),
    };
    const plan = chosen.map(bot => {
      const tasks = ofBot(all.tasks, bot.botId).filter(t => t.origin !== 'summary');
      const finished = tasks.filter(t => FINISHED.includes(t.status));
      const finishedIds = new Set(finished.map(t => t.taskId));
      return {
        bot, finished, finishedIds,
        messages: source.messages(bot.botId),
        notes: ofBot(all.notes, bot.botId),
        revisions: ofBot(all.revisions, bot.botId),
        routines: ofBot(all.routines, bot.botId),
        memories: ofBot(all.memories, bot.botId),
        results: ofBot(all.results, bot.botId).filter(d => finishedIds.has(d.taskId)),
        skippedTasks: tasks.length - finished.length,
      };
    });
    if (options.dryRun) {
      const done = existsSync(join(to, 'product.sqlite')) ? migratedIds(to) : new Map<string, string>();
      for (const item of plan) {
        const existing = done.get(item.bot.botId);
        if (existing) {
          result.skipped.push({ botId: item.bot.botId, reason: `已迁入为「${existing}」，跳过` });
          continue;
        }
        result.migrated.push({
          from: item.bot.botId, to: '(未执行)', name: item.bot.name, skippedTasks: item.skippedTasks,
          counts: {
            messages: item.messages.length, tasks: item.finished.length, notes: item.notes.length, routines: item.routines.length,
            memories: item.memories.length, results: item.results.length,
          },
        });
      }
      return result;
    }
    mkdirSync(to, { recursive: true, mode: 0o700 });
    const lock = tryAcquireHostLock(to);
    if (!lock) throw new AppError(TARGET_LOCKED, 409);
    try {
      backupTarget(to, stamp);
      let failure: string | undefined;
      const store = new ProductStore(join(to, 'product.sqlite'));
      try {
        const targetBots = new BotService(store);
        const already = new Map(
          targetBots.list().map(b => [(b as MigratedDefinition).migratedFrom?.botId, b.name] as const).filter(([id]) => id)
        );
        const exists = (kind: string, id: string) => store.get(kind, id) !== undefined;
        const messageExists = store.db.prepare('SELECT 1 FROM messages WHERE id=?');
        for (const item of plan) {
          const existing = already.get(item.bot.botId);
          if (existing) {
            result.skipped.push({ botId: item.bot.botId, reason: `已迁入为「${existing}」，跳过` });
            continue;
          }
          // Ids are kept, so a target that already holds any of them (a restore of the same source, another copy)
          // would be silently merged into; refuse instead.
          const collision = item.finished.some(t => exists('task', t.taskId))
            || item.notes.some(n => exists('bot-library', n.id))
            || item.routines.some(r => exists('bot-routine', r.id))
            || item.memories.some(m => exists('bot-memory', m.id))
            || item.results.some(d => exists('deliverable', d.id))
            || item.messages.some(m => messageExists.get(m.id) !== undefined);
          if (collision) {
            result.skipped.push({ botId: item.bot.botId, reason: '目标已有同样 id 的记录，不能合并' });
            continue;
          }
          // Originals go first: an orphaned file is harmless, a committed Bot without its files is not.
          for (const note of item.notes.filter(n => n.document)) {
            const original = join(from, 'library-files', note.id);
            if (existsSync(original)) {
              mkdirSync(join(to, 'library-files'), { recursive: true, mode: 0o700 });
              copyFileSync(original, join(to, 'library-files', note.id));
            }
          }
          const newId = randomUUID();
          let messagesWritten = 0;
          store.transaction(() => {
            const definition: MigratedDefinition = {
              ...item.bot, botId: newId, ownerId: 'local-owner', migratedFrom: { dir: basename(from), botId: item.bot.botId, at: stamp },
            };
            store.put('bot', newId, definition);
            for (const task of item.finished) {
              store.put('task', task.taskId, { ...task, botId: newId, botSnapshot: { ...task.botSnapshot, botId: newId } });
            }
            const insert = store.db.prepare(
              'INSERT OR IGNORE INTO messages(id,bot_id,task_id,role,content,created_at) VALUES(?,?,?,?,?,?)'
            );
            // The request text of unfinished work stays as plain history; the task itself does not come along.
            for (const m of item.messages) {
              const taskId = m.task_id && item.finishedIds.has(m.task_id) ? m.task_id : null;
              messagesWritten += Number(insert.run(m.id, newId, taskId, m.role, m.content, m.created_at).changes);
            }
            for (const note of item.notes) store.put('bot-library', note.id, { ...note, botId: newId });
            for (const rev of item.revisions) store.put('bot-library-rev', `${rev.noteId}:${rev.revision}`, { ...rev, botId: newId });
            for (const routine of item.routines) {
              const copy: BotRoutine = { ...routine, botId: newId, paused: true };
              delete copy.nextRunAt;
              delete copy.lastError;
              if (copy.lastTaskId && !item.finishedIds.has(copy.lastTaskId)) delete copy.lastTaskId;
              store.put('bot-routine', routine.id, copy);
            }
            for (const memory of item.memories) store.put('bot-memory', memory.id, { ...memory, botId: newId });
            for (const deliverable of item.results) store.put('deliverable', deliverable.id, { ...deliverable, botId: newId });
            const capability = source.record<{ web?: boolean }>('bot-capability', item.bot.botId);
            if (capability) store.put('bot-capability', newId, capability);
          });
          result.migrated.push({
            from: item.bot.botId, to: newId, name: item.bot.name, skippedTasks: item.skippedTasks,
            counts: {
              messages: messagesWritten, tasks: item.finished.length, notes: item.notes.length, routines: item.routines.length,
              memories: item.memories.length, results: item.results.length,
            },
          });
        }
        if (options.withBudget) {
          const budget = source.record<unknown>('settings', 'model-budget');
          if (budget) store.put('settings', 'model-budget', budget);
        }
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
        throw error;
      } finally {
        store.close();
        // Whatever happened, the manifest says which Bots were committed before it.
        const manifests = join(to, 'migrations');
        mkdirSync(manifests, { recursive: true, mode: 0o700 });
        const manifestPath = join(manifests, `${stamp}.json`);
        writeFileSync(manifestPath, JSON.stringify({
          from, to, at: stamp, bots: result.migrated, skipped: result.skipped, ...(failure ? { error: failure } : {}),
          withBudget: Boolean(options.withBudget), withCredentials: Boolean(options.withCredentials),
        }, null, 2), { mode: 0o600 });
        result.manifestPath = manifestPath;
      }
      if (options.withCredentials && existsSync(join(from, 'credentials.json'))) {
        copyFileSync(join(from, 'credentials.json'), join(to, 'credentials.json'));
      }
    } finally {
      lock.release();
    }
    return result;
  } finally {
    source.close();
  }
}
