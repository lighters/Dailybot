import { randomUUID } from 'node:crypto';
import { digestSummary } from '../contracts/digest.js';
import { type TaskRecord, type TaskStatus } from '../contracts/domain.js';
import type { ProductStore } from '../storage/product-store.js';
import type { InboxItem } from '../contracts/inbox.js';

/** A claim the Mac client never answered is not handed out again: a missing notification beats a repeated one. */
export const CLAIM_TIMEOUT_MS = 2 * 60_000;
/** Results that waited longer than this for a client (it was quit) stay unread in the app instead of popping up late. */
export const STALE_AFTER_MS = 12 * 60 * 60_000;
/** More results than this at once (the client was quit for a while) become one summary notification. */
export const GROUP_THRESHOLD = 3;
/** The client reports every few seconds; after this long without a report it is shown as not running. */
const CLIENT_SILENT_AFTER_MS = 30_000;
const RECENT_NOTIFICATIONS = 5;
/** Plan results the inbox lists, newest first. */
const INBOX_LIMIT = 50;
const BODY_MAX_CHARACTERS = 120;
const RECORD = 'notification';
const CLIENT_RECORD = 'notification-client';
const CLIENT_ID = 'mac';
const TEST_TITLE = 'Dailybot 测试通知';
const TEST_BODY = '系统通知可以送达。计划到点的结果会这样提醒你。';
const GROUP_TITLE = 'Dailybot';
const FAILED_BODY = 'Dailybot 没能完成这次计划，打开聊天查看原因。';
const DEFAULT_ROUTINE_NAME = '计划';

const NOTIFICATION_STATUSES = ['pending', 'sending', 'sent', 'failed', 'unknown', 'skipped'] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];
export const CLIENT_PERMISSIONS = ['granted', 'denied', 'not-determined', 'unsupported', 'unknown'] as const;
export type ClientPermission = (typeof CLIENT_PERMISSIONS)[number];
export const FAILURE_REASONS = ['permission-denied', 'system-error'] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];
type SkipReason = 'stale' | 'seen' | 'unchanged';
/** What a watching plan's run opens with when nothing changed (see the routine instructions). */
export const UNCHANGED_MARK = '【无变化】';
// The mark must stand alone on the first line: "【无变化】但新增了 #7" describes a change and still reminds.
const UNCHANGED_LINE = new RegExp(`^${UNCHANGED_MARK}\\s*(\\n|$)`);

export function unchangedRun(task: TaskRecord, response: string): boolean {
  return Boolean(task.routineExecution?.onlyChanges && UNCHANGED_LINE.test(response.trim()));
}

export interface NotificationRecord {
  id: string;
  kind: 'routine' | 'test';
  botId?: string;
  taskId?: string;
  routineId?: string;
  title: string;
  body: string;
  status: NotificationStatus;
  reason?: FailureReason | SkipReason;
  createdAt: string;
  updatedAt: string;
  claimedAt?: string;
  deliveredAt?: string;
  seenAt?: string;
}

/** What the Mac client shows: one record, or a summary standing for several (`ids`). */
export interface ClaimItem { id: string; ids: string[]; title: string; body: string; botId?: string }

interface ClientRecord { permission: ClientPermission; updatedAt: string }

function preview(response: string): string {
  const plain = response.replace(/[#*`>]+/gu, '').replace(/\s+/gu, ' ').trim();
  return plain.length > BODY_MAX_CHARACTERS ? `${plain.slice(0, BODY_MAX_CHARACTERS)}…` : plain;
}

// A 动态 issue's reply is one line pointing at its card; the notification names the items too.
const withSummary = (response: string, task: TaskRecord) =>
  task.digest?.length ? `${response.trim()} ${digestSummary(task.digest)}` : response;

/** Called inside the transaction that settles a plan run, so each run yields at most one notification. */
export function recordRoutineResult(store: ProductStore, task: TaskRecord, status: TaskStatus, response?: string) {
  if (task.origin !== 'routine' || (status !== 'succeeded' && status !== 'failed')) return;
  const id = `routine:${task.taskId}`;
  if (store.get(RECORD, id)) return;
  const name = `${task.botSnapshot.name} · ${task.routineExecution?.routineName ?? DEFAULT_ROUTINE_NAME}`;
  const succeeded = status === 'succeeded' && response?.trim();
  const now = new Date().toISOString();
  // A watching plan that found nothing new is kept and listed, but neither notifies nor waits as unread.
  const unchanged = Boolean(succeeded && unchangedRun(task, response!));
  const record: NotificationRecord = {
    id, kind: 'routine', botId: task.botId, taskId: task.taskId, routineId: task.routineExecution?.routineId,
    title: succeeded ? name : `${name}未完成`, body: succeeded ? preview(withSummary(response!, task)) : FAILED_BODY,
    status: unchanged ? 'skipped' : 'pending', ...(unchanged ? { reason: 'unchanged' as const, seenAt: now } : {}),
    createdAt: now, updatedAt: now,
  };
  store.put(RECORD, id, record);
}

export class NotificationService {
  private lastReportAt?: number;

  constructor(private readonly store: ProductStore, private readonly now: () => number = Date.now) {}

  private iso() {
    return new Date(this.now()).toISOString();
  }

  private save(record: NotificationRecord, patch: Partial<NotificationRecord>) {
    this.store.put(RECORD, record.id, { ...record, ...patch, updatedAt: this.iso() });
  }

  /** Sorts out what may still be shown: seen or stale results are skipped, never shown. */
  private claimable(): NotificationRecord[] {
    const result: NotificationRecord[] = [];
    for (const record of this.store.listWhere<NotificationRecord>(RECORD, { status: ['pending'] })) {
      if (this.now() - Date.parse(record.createdAt) > STALE_AFTER_MS) this.save(record, { status: 'skipped', reason: 'stale' });
      else if (record.seenAt) this.save(record, { status: 'skipped', reason: 'seen' });
      else result.push(record);
    }
    return result;
  }

  reportClient(permission: ClientPermission): { pending: number } {
    this.lastReportAt = this.now();
    return this.store.transaction(() => {
      // Written only on change: the client reports every few seconds.
      if (this.store.get<ClientRecord>(CLIENT_RECORD, CLIENT_ID)?.permission !== permission) {
        this.store.put(CLIENT_RECORD, CLIENT_ID, { permission, updatedAt: this.iso() });
      }
      return { pending: this.claimable().length };
    });
  }

  claim(): ClaimItem[] {
    return this.store.transaction(() => {
      for (const record of this.store.listWhere<NotificationRecord>(RECORD, { status: ['sending'] })) {
        if (this.now() - Date.parse(record.claimedAt ?? record.updatedAt) > CLAIM_TIMEOUT_MS) {
          this.save(record, { status: 'unknown' });
        }
      }
      const records = this.claimable();
      const claimedAt = this.iso();
      for (const record of records) this.save(record, { status: 'sending', claimedAt });
      if (records.length > GROUP_THRESHOLD) {
        const ids = records.map(record => record.id);
        return [{ id: `group:${ids[0]}`, ids, title: GROUP_TITLE, body: `有 ${records.length} 条计划结果` }];
      }
      return records.map(record => ({
        id: record.id, ids: [record.id], title: record.title, body: record.body, ...(record.botId ? { botId: record.botId } : {}),
      }));
    });
  }

  /** A late answer for a claim already marked unknown still records what really happened. */
  ack(ids: string[], result: 'sent' | 'failed', reason?: FailureReason) {
    this.store.transaction(() => {
      for (const id of ids) {
        const record = this.store.get<NotificationRecord>(RECORD, id);
        if (!record || (record.status !== 'sending' && record.status !== 'unknown')) continue;
        this.save(record, result === 'sent'
          ? { status: 'sent', deliveredAt: this.iso(), reason: undefined }
          : { status: 'failed', reason: reason ?? 'system-error' });
      }
    });
  }

  createTest(): NotificationRecord {
    const now = this.iso();
    const record: NotificationRecord = {
      id: `test:${randomUUID()}`, kind: 'test', title: TEST_TITLE, body: TEST_BODY, status: 'pending', createdAt: now, updatedAt: now,
    };
    this.store.put(RECORD, record.id, record);
    return record;
  }

  markSeen(botId: string) {
    this.store.transaction(() => {
      const seenAt = this.iso();
      for (const record of this.store.listWhere<NotificationRecord>(RECORD, { botId })) {
        if (!record.seenAt) this.save(record, { seenAt });
      }
    });
  }

  deliveriesForBot(botId: string): Record<string, Pick<NotificationRecord, 'status' | 'reason' | 'seenAt'>> {
    const result: Record<string, Pick<NotificationRecord, 'status' | 'reason' | 'seenAt'>> = {};
    for (const record of this.store.listWhere<NotificationRecord>(RECORD, { botId })) {
      if (record.taskId) result[record.taskId] = { status: record.status, reason: record.reason, seenAt: record.seenAt };
    }
    return result;
  }

  inbox(limit = INBOX_LIMIT): InboxItem[] {
    // Plan runs are the `routine:` records; a settings test notification is not a result to come back to.
    const rows = this.store.db.prepare(
      `SELECT data FROM records WHERE kind=? AND id LIKE 'routine:%' AND bot_id IS NOT NULL ORDER BY rowid DESC LIMIT ?`,
    ).all(RECORD, limit) as { data: string }[];
    return rows.flatMap(row => {
      const record = JSON.parse(row.data) as NotificationRecord;
      const task = record.taskId ? this.store.get<TaskRecord>('task', record.taskId) : undefined;
      if (!task || !record.botId) return [];
      // A run that ended without a reply was notified as not done; the inbox says the same.
      const status = task.status === 'succeeded' && record.body !== FAILED_BODY ? 'succeeded' : 'failed';
      return [{
        taskId: task.taskId,
        botId: record.botId,
        routineName: task.routineExecution?.routineName ?? DEFAULT_ROUTINE_NAME,
        status,
        // The cause of a failed run stays in its chat notice, which knows more than the stored failure kind.
        preview: status === 'succeeded' ? record.body : '',
        unread: !record.seenAt,
        ...(record.reason === 'unchanged' ? { unchanged: true } : {}),
        ...(task.routineExecution?.manual ? { manual: true as const } : {}),
        materials: task.libraryContext?.length ?? 0,
        createdAt: record.createdAt,
      } satisfies InboxItem];
    });
  }

  unseenByBot(): Record<string, number> {
    const rows = this.store.db.prepare(
      `SELECT bot_id, COUNT(*) AS n FROM records WHERE kind=? AND bot_id IS NOT NULL
        AND json_extract(data,'$.seenAt') IS NULL GROUP BY bot_id`,
    ).all(RECORD) as { bot_id: string; n: number }[];
    return Object.fromEntries(rows.map(row => [row.bot_id, Number(row.n)]));
  }

  status() {
    const client = this.store.get<ClientRecord>(CLIENT_RECORD, CLIENT_ID);
    const connected = this.lastReportAt !== undefined && this.now() - this.lastReportAt <= CLIENT_SILENT_AFTER_MS;
    return {
      client: client ? { permission: client.permission, connected } : undefined,
      // listWhere returns the newest few oldest-first.
      recent: this.store.listWhere<NotificationRecord>(RECORD, { order: 'desc', limit: RECENT_NOTIFICATIONS }).reverse(),
    };
  }
}
