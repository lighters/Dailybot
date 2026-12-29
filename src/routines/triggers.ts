import { createHash } from 'node:crypto';
import { PLAN_SKILL_GONE, skillActive } from '../skills/service.js';
import { AppError, text, type BotDefinition, type TaskRecord } from '../contracts/domain.js';
import {
  ModelAdmissionError,
  modelAdmissionError,
  type ModelAvailability,
} from '../contracts/model-availability.js';
import { ConnectorError, type MailCursor, type MailHeaders, type MailPollResult } from '../connectors/framework/contract.js';
import type { ConnectorService } from '../connectors/framework/service.js';
import { MAIL_MAILBOX_CHARACTERS } from '../connectors/plugins/imap/read-tools.js';
import type { ProductStore } from '../storage/product-store.js';
import type { SendOptions, TaskService } from '../tasks/service.js';
import type { BotRoutine } from '../bots/workspace.js';
import { routineRunBusy } from './schedule.js';
import { APP_SOURCE_OR_MAIL, routineAppSource } from './app-source.js';
import {
  MAIL_POLL_INTERVAL_MS, MAIL_TRIGGER_FILTER_CHARACTERS, MAIL_TRIGGER_SOURCE, type MailTrigger,
} from './mail-trigger.js';

/** Mails copied into one run; more in the same poll are counted in the snapshot, not dropped silently. */
export const MAIL_TRIGGER_MAX_MAILS = 10;
/** New mails whose headers one poll checks; the rest of a larger burst waits for the next poll. */
const MAIL_TRIGGER_SCAN_LIMIT = 200;
/** A dry run checks this many of the folder's latest mails. */
const MAIL_DRY_RUN_COUNT = 20;

export const MAIL_CURSOR = 'mail-trigger-cursor';
export const MAIL_EVENT = 'mail-trigger-event';

/** Per plan: where its folder's new mail starts, and what the last check found. */
export interface MailCursorRecord extends MailCursor {
  routineId: string;
  account: string;
  mailbox: string;
  checkedAt: string;
  /** The folder's UIDVALIDITY changed at this time; mail from before it was not replayed. */
  resetAt?: string;
  /** The last check failed for a reason that may pass (network, server); polling goes on. */
  lastPollError?: string;
}

/**
 * Recorded with the run's admission, so the same mail never starts a second run of that plan; stored under
 * `<routineId>:<eventId>` because two plans may watch one folder. Kept until the cursor has moved past the run after
 * it (see putCursor): by then no check can read that mail again.
 */
interface MailEventRecord {
  eventId: string;
  routineId: string;
  taskId: string;
  uidValidity: number;
  uid: number;
}

interface MailDryRun {
  checked: number;
  matches: Omit<MailHeaders, 'uid' | 'deliveredTo'>[];
}

const NEEDS_RECONNECT = '邮箱连接已失效（密码或授权码不再有效），计划已暂停；请在设置 → 连接里重新填写后恢复';
const grantGone = (mailbox: string) => `邮箱文件夹「${mailbox}」已不再授权给这个助手，计划已暂停；重新授权后再恢复`;
const POLL_FAILED = '这次没能检查邮箱，5 分钟后再试';
const ALREADY_ADMITTED = '这些邮件已经触发过计划';
const PLAN_CHANGED = '计划已变更，忽略过期的邮件触发';
// Read as 等待可用预算 by the plan row (web/src/task-outcome.ts matches 预算).
export const MAIL_BUDGET_WAIT = '今天的模型预算已用完，新邮件会在预算恢复后一起处理';
const BUDGET_SPENT = '今天的模型预算已用完';
/** Mail sessions open at once from the host tick: plans share one mailbox account, and servers limit connections. */
const MAIL_POLLS_AT_ONCE = 1;

const optionalFilter = (value: unknown, label: string) =>
  value === undefined || value === null || value === '' ? undefined : text(value, label, MAIL_TRIGGER_FILTER_CHARACTERS);

export function validateMailTrigger(value: unknown): MailTrigger {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppError('邮件触发设置无效');
  const input = value as Record<string, unknown>;
  if (input.source !== MAIL_TRIGGER_SOURCE) throw new AppError('目前只支持按 IMAP 邮箱的新邮件触发');
  const mailbox = text(input.mailbox, '邮箱文件夹', MAIL_MAILBOX_CHARACTERS);
  const to = optionalFilter(input.to, '收件人');
  if (to?.startsWith('+') && !/^\+[^\s@+]+$/u.test(to)) throw new AppError('收件人标签应写成 +标签，例如 +minutes');
  const from = optionalFilter(input.from, '发件人');
  const subject = optionalFilter(input.subject, '主题');
  return {
    source: MAIL_TRIGGER_SOURCE, mailbox,
    ...(to ? { to } : {}), ...(from ? { from } : {}), ...(subject ? { subject } : {}),
  };
}

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** All given filters must hold; text is compared ignoring case. Recipients include where the mail was delivered. */
export function mailMatches(trigger: MailTrigger, mail: MailHeaders): boolean {
  const has = (field: string, part: string) => field.toLowerCase().includes(part.toLowerCase());
  const recipients = [mail.to, mail.cc ?? '', mail.deliveredTo ?? ''].join(', ');
  if (trigger.to?.startsWith('+')) {
    // `+min` must not match me+minutes@…: the tag ends at the @.
    if (!new RegExp(`${escaped(trigger.to)}@`, 'iu').test(recipients)) return false;
  } else if (trigger.to && !has(recipients, trigger.to)) return false;
  if (trigger.from && !has(mail.from, trigger.from)) return false;
  return !(trigger.subject && !has(mail.subject, trigger.subject));
}

const mailEventId = (account: string, mailbox: string, uidValidity: number, uid: number) =>
  `${account}:${mailbox}:${uidValidity}:${uid}`;

interface MailTriggerHooks {
  /** The folder was read and nothing is saved yet. */
  afterMailPoll?: (routineId: string) => void;
  /** The run, its event ids and the advanced cursor are saved together. */
  afterMailAdmission?: (taskId: string) => void;
}

/**
 * Polls each mail-triggered plan's folder from the host's one plan tick. A poll's admission, its event ids and the
 * advanced cursor commit in one transaction: a host killed before it re-reads the same mail, one killed after it
 * finds the ids already recorded.
 */
export class MailTriggerService {
  private polling = new Set<string>();
  private started = new Set<Promise<unknown>>();
  private closed = false;
  private stop = new AbortController();
  private lastPoll = new Map<string, number>();

  constructor(
    private store: ProductStore,
    private tasks: TaskService,
    private connectors: ConnectorService,
    private budgetSpent: (now: number) => boolean,
    private hooks: MailTriggerHooks = {},
    private modelAvailability?: () => ModelAvailability,
  ) {}

  /** Return the next poll deadline. Only a due plan waiting for a free session needs the old one-second retry. */
  tick(routines: readonly BotRoutine[], now: number): number {
    let next = Infinity;
    if (this.closed) return next;
    for (const routine of routines) {
      if (!this.eligible(routine)) continue;
      const due = (this.lastPoll.get(routine.id) ?? -Infinity) + MAIL_POLL_INTERVAL_MS;
      if (due > now) {
        next = Math.min(next, due);
        continue;
      }
      if (this.polling.size >= MAIL_POLLS_AT_ONCE || this.polling.has(routine.id)) {
        next = Math.min(next, now + 1000);
        continue;
      }
      this.lastPoll.set(routine.id, now);
      next = Math.min(next, now + MAIL_POLL_INTERVAL_MS);
      // A failure no check foresaw is shown on the plan and retried at the next interval, never left unhandled.
      const started = this.poll(routine.id).catch(() => {
        if (!this.closed) this.noteFailure(routine.id);
      });
      this.started.add(started);
      void started.finally(() => this.started.delete(started));
    }
    return next;
  }

  private eligible(routine: BotRoutine | undefined): routine is BotRoutine & { trigger: MailTrigger } {
    if (!routine?.trigger || routine.deleted || routine.paused) return false;
    return this.store.get<BotDefinition>('bot', routine.botId)?.status === 'active';
  }

  private current(routine: BotRoutine): boolean {
    const latest = this.store.get<BotRoutine>('bot-routine', routine.id);
    return this.eligible(latest) && latest.revision === routine.revision;
  }

  private pause(routine: BotRoutine, reason: string): void {
    this.store.transaction(() => {
      const latest = this.store.get<BotRoutine>('bot-routine', routine.id);
      if (!latest || !this.current(routine)) return;
      this.store.put('bot-routine', routine.id, {
        ...latest, paused: true, lastError: reason, revision: latest.revision + 1, updatedAt: new Date().toISOString(),
      });
    });
  }

  /** Why the plan cannot read its folder now, if it cannot; checked before every poll and dry run. */
  private blocked(routine: BotRoutine & { trigger: MailTrigger }): string | undefined {
    if (routineAppSource(this.store, routine)) return APP_SOURCE_OR_MAIL;
    if (routine.skillId && !skillActive(this.store, routine.skillId)) return PLAN_SKILL_GONE;
    if (this.connectors.installed(MAIL_TRIGGER_SOURCE)?.status !== 'connected') return NEEDS_RECONNECT;
    const { mailbox } = routine.trigger;
    if (!this.connectors.grantedNow(routine.botId, MAIL_TRIGGER_SOURCE, mailbox)) return grantGone(mailbox);
    return undefined;
  }

  private cursorFor(routine: BotRoutine & { trigger: MailTrigger }): MailCursorRecord | undefined {
    const saved = this.store.get<MailCursorRecord>(MAIL_CURSOR, routine.id);
    return saved?.mailbox === routine.trigger.mailbox ? saved : undefined;
  }

  /** One check of one plan's folder; returns the admitted run, if the check started one. */
  async poll(routineId: string): Promise<TaskRecord | undefined> {
    const routine = this.store.get<BotRoutine>('bot-routine', routineId);
    if (!this.eligible(routine) || this.polling.has(routineId)) return undefined;
    // A run still going takes the next mails with it later: the cursor stays, so they coalesce into one run.
    const last = routine.lastTaskId ? this.store.get<TaskRecord>('task', routine.lastTaskId) : undefined;
    if (routineRunBusy(last)) return undefined;
    const availability = this.modelAvailability?.();
    if (availability && !availability.canRun) {
      this.waitWith(routine, modelAdmissionError(availability).message);
      return undefined;
    }
    if (this.budgetSpent(Date.now())) {
      this.waitWith(routine, MAIL_BUDGET_WAIT);
      return undefined;
    }
    const reason = this.blocked(routine);
    if (reason) {
      this.pause(routine, reason);
      return undefined;
    }
    this.polling.add(routineId);
    try {
      return await this.check(routine);
    } finally {
      this.polling.delete(routineId);
    }
  }

  private async check(routine: BotRoutine & { trigger: MailTrigger }): Promise<TaskRecord | undefined> {
    const saved = this.cursorFor(routine);
    let polled: { account: string; result: MailPollResult };
    try {
      polled = await this.connectors.mailSession(MAIL_TRIGGER_SOURCE, (mail, imap, account) => mail.poll(imap, {
        mailbox: routine.trigger.mailbox,
        // A different mailbox account behind the same connector is a new folder: start from its current end.
        cursor: saved?.account === account ? saved : undefined,
        matches: mail => mailMatches(routine.trigger, mail),
        maxMessages: MAIL_TRIGGER_MAX_MAILS,
        scanLimit: MAIL_TRIGGER_SCAN_LIMIT,
      }), this.stop.signal);
    } catch (error) {
      if (this.closed) return undefined;
      if (error instanceof ConnectorError && error.kind === 'needs_reauth') this.pause(routine, NEEDS_RECONNECT);
      else this.noteFailure(routine.id);
      return undefined;
    }
    // The host is closing: what was read is read again by the next host, from the same cursor.
    if (this.closed) return undefined;
    this.hooks.afterMailPoll?.(routine.id);
    const availability = this.modelAvailability?.();
    if (availability && !availability.canRun) {
      this.waitWith(routine, modelAdmissionError(availability).message);
      return undefined;
    }
    const { account, result } = polled;
    const { mailbox } = routine.trigger;
    const ids = new Map(result.matchedUids.map(uid => [uid, mailEventId(account, mailbox, result.cursor.uidValidity, uid)]));
    const recorded = (uid: number) => this.store.get<MailEventRecord>(MAIL_EVENT, `${routine.id}:${ids.get(uid)}`);
    const fresh = result.matchedUids.filter(uid => !recorded(uid));
    if (!fresh.length) return this.saveCursor(routine, account, result, result.reset);
    const eventIds = fresh.map(uid => ids.get(uid)!);
    const mails = result.mails
      .filter(mail => fresh.includes(mail.uid))
      .map(({ uid: _uid, deliveredTo: _deliveredTo, ...mail }) => mail);
    const digest = createHash('sha256').update(eventIds.join('\n')).digest('hex').slice(0, 32);
    const now = new Date().toISOString();
    const task = this.admit(routine, `mail:${routine.id}:v${routine.revision}:${digest}`, {
      guard: () => {
        if (!this.current(routine)) throw new AppError(PLAN_CHANGED, 409);
        // A grant revoked while the folder was read does not bump the plan's revision; check it again here.
        const reason = this.blocked(routine);
        if (reason) throw new AppError(reason, 409);
        if (fresh.some(recorded)) throw new AppError(ALREADY_ADMITTED, 409);
        if (this.budgetSpent(Date.now())) throw new AppError(BUDGET_SPENT, 409);
      },
      origin: 'routine',
      routineExecution: {
        routineId: routine.id, routineName: routine.name, scheduledAt: now, revision: routine.revision,
        ...(routine.notifyOnlyOnChange ? { onlyChanges: true } : {}), ...(routine.skillId ? { skillId: routine.skillId } : {}),
        mail: { mailbox: routine.trigger.mailbox, count: fresh.length },
      },
      mailSnapshot: { mailbox: routine.trigger.mailbox, mails, omitted: fresh.length - mails.length, unscanned: result.unscanned },
      onAdmitted: admitted => {
        const { uidValidity } = result.cursor;
        fresh.forEach((uid, index) => {
          const eventId = eventIds[index];
          const record: MailEventRecord = { eventId, routineId: routine.id, taskId: admitted.taskId, uidValidity, uid };
          this.store.put(MAIL_EVENT, `${routine.id}:${eventId}`, record);
        });
        this.putCursor(routine, account, result, false);
        const latest = this.store.get<BotRoutine>('bot-routine', routine.id)!;
        this.store.put('bot-routine', routine.id, {
          ...latest, lastTaskId: admitted.taskId, lastError: undefined, updatedAt: now,
        });
      },
    });
    if (task) this.hooks.afterMailAdmission?.(task.taskId);
    return task;
  }

  /**
   * The plan changed while its folder was read, or the same mail was taken by another check: nothing is admitted
   * and the cursor stays, so the next check reads the mail again under the plan as it is then. Any other refusal
   * (its source result gone, say) would refuse every later mail too, so the plan stops and says why, as a due
   * scheduled run does.
   */
  private admit(routine: BotRoutine, requestId: string, options: SendOptions): TaskRecord | undefined {
    try {
      return this.tasks.send(routine.botId, routine.prompt, requestId, options);
    } catch (error) {
      if (error instanceof ModelAdmissionError) {
        this.waitWith(routine, error.message);
        return undefined;
      }
      if (!(error instanceof AppError)) throw error;
      if (error.message === BUDGET_SPENT) this.waitWith(routine, MAIL_BUDGET_WAIT);
      else if (error.message !== PLAN_CHANGED && error.message !== ALREADY_ADMITTED) this.pause(routine, error.message);
      return undefined;
    }
  }

  /** The mail stays in the folder past the cursor; the plan says why it has not run yet. */
  private waitWith(routine: BotRoutine, reason: string): void {
    this.store.transaction(() => {
      const latest = this.store.get<BotRoutine>('bot-routine', routine.id);
      if (!latest || !this.current(routine) || latest.lastError === reason) return;
      this.store.put('bot-routine', routine.id, { ...latest, lastError: reason });
    });
  }

  /** Only a plan that has been checked before has a cursor to carry the note; a first check simply runs again. */
  private noteFailure(routineId: string): void {
    const saved = this.store.get<MailCursorRecord>(MAIL_CURSOR, routineId);
    if (saved) this.store.put(MAIL_CURSOR, routineId, { ...saved, lastPollError: POLL_FAILED });
  }

  private putCursor(routine: BotRoutine & { trigger: MailTrigger }, account: string, result: MailPollResult, reset: boolean) {
    const previous = this.cursorFor(routine);
    const resetAt = reset ? new Date().toISOString() : previous?.resetAt;
    // Below the cursor this check started from, no later check can read a mail again: cursor and ids commit together.
    for (const event of this.store.listByIdPrefix<MailEventRecord>(MAIL_EVENT, `${routine.id}:`)) {
      const stale = event.uidValidity !== result.cursor.uidValidity || (previous !== undefined && event.uid < previous.uidNext);
      if (stale) this.store.remove(MAIL_EVENT, `${routine.id}:${event.eventId}`);
    }
    const record: MailCursorRecord = {
      routineId: routine.id, account, mailbox: routine.trigger.mailbox, ...result.cursor, checkedAt: new Date().toISOString(),
      ...(resetAt ? { resetAt } : {}),
    };
    this.store.put(MAIL_CURSOR, routine.id, record);
  }

  private saveCursor(routine: BotRoutine & { trigger: MailTrigger }, account: string, result: MailPollResult, reset: boolean) {
    this.store.transaction(() => {
      if (!this.current(routine)) return;
      this.putCursor(routine, account, result, reset);
      const latest = this.store.get<BotRoutine>('bot-routine', routine.id);
      if (latest?.lastError) {
        this.store.put('bot-routine', routine.id, { ...latest, lastError: undefined });
      }
    });
    return undefined;
  }

  /** Which of the folder's latest mails the filters match; saves nothing, admits nothing, calls no model. */
  async dryRun(routine: BotRoutine): Promise<MailDryRun> {
    if (!routine.trigger) throw new AppError('这个计划不是按新邮件触发的', 409);
    const trigger = routine.trigger;
    const reason = this.blocked({ ...routine, trigger });
    if (reason) throw new AppError(reason.replace(/，计划已暂停/u, ''), 409);
    try {
      const { result } = await this.connectors.mailSession(MAIL_TRIGGER_SOURCE, (mail, imap) =>
        mail.recent(imap, trigger.mailbox, MAIL_DRY_RUN_COUNT));
      return {
        checked: result.length,
        matches: result
          .filter(mail => mailMatches(trigger, mail))
          .map(({ uid: _uid, deliveredTo: _deliveredTo, ...mail }) => mail),
      };
    } catch (error) {
      if (error instanceof ConnectorError) throw new AppError(error.message, error.kind === 'needs_reauth' ? 401 : 502);
      throw error;
    }
  }

  /** What the plan row shows about its folder. */
  status(routineId: string): Pick<MailCursorRecord, 'checkedAt' | 'resetAt' | 'lastPollError'> | undefined {
    const saved = this.store.get<MailCursorRecord>(MAIL_CURSOR, routineId);
    if (!saved) return undefined;
    return {
      checkedAt: saved.checkedAt,
      ...(saved.resetAt ? { resetAt: saved.resetAt } : {}),
      ...(saved.lastPollError ? { lastPollError: saved.lastPollError } : {}),
    };
  }

  /** Before the store closes: no new checks, and the ones out finish without writing. */
  async close(): Promise<void> {
    this.closed = true;
    this.stop.abort();
    await Promise.all(this.started);
  }

  /** The folder is granted to the assistant right now. */
  granted(botId: string, mailbox: string): boolean {
    return this.connectors.grantedNow(botId, MAIL_TRIGGER_SOURCE, mailbox);
  }

  /** Mail that arrived while the plan was paused or pointed elsewhere does not run it later. */
  forget(routineId: string): void {
    this.store.remove(MAIL_CURSOR, routineId);
  }
}
