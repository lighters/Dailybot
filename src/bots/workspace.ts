import { randomUUID } from 'node:crypto';
import { SchedulerWake } from '../app/scheduler-wake.js';
import { LIBRARY_FULL_MESSAGE, LIBRARY_MAX_NOTES, LIBRARY_PREVIEW_CHARACTERS } from '../contracts/library-context.js';
import { hostname } from 'node:os';
import {
  AppError, PLAN_NAME_MAX, PLAN_PROMPT_MAX, text, type BotDefinition, type LibraryDocument, type RoutineSource, type TaskRecord,
} from '../contracts/domain.js';
import {
  ModelAdmissionError,
  modelAdmissionError,
  type ModelAvailability,
} from '../contracts/model-availability.js';
import type { Skill } from '../contracts/skills.js';
import { APP_SOURCE_CHANGED, sameAppSource, type AppSource, type AppSourceReceipt } from '../contracts/app-source.js';
import type { IssueBlock, IssueWatch, IssueWatchStatus } from '../contracts/issue-watch.js';
import { deliverableId, type Deliverable } from '../contracts/deliverable.js';
import { PLAN_SKILL_GONE as SKILL_GONE, skillActive } from '../skills/service.js';
import { UPCOMING_PLANS, type UpcomingPlan } from '../contracts/inbox.js';
import { GOAL_KIND, type Goal, type RoutineGoalChoice } from '../contracts/goals.js';
import { ProductStore } from '../storage/product-store.js';
import type { TaskService } from '../tasks/service.js';
import {
  describeSchedule, nextOccurrence, PREVIOUS_STILL_RUNNING, routineRunBusy, untilEnds, validateSchedule, type RoutineSchedule,
} from '../routines/schedule.js';
import { routineIntent, singleRoutineReference } from '../routines/intent.js';
import { APP_SOURCE_OR_MAIL, inheritAppSource, routineAppSource } from '../routines/app-source.js';
import {
  blockIssue, forgetIssueCheck, ISSUE_BLOCK, IssueAccessError, type IssueCheck, type IssueRecovery,
  IssueWatchService, recordIssueCheck, validatedIssueWatch, withIssueStatus,
} from '../routines/issue-watch.js';
import { MailTriggerService, validateMailTrigger } from '../routines/triggers.js';
import { describeMailTrigger, mailFolderName, MAIL_TRIGGER_SOURCE, type MailTrigger } from '../routines/mail-trigger.js';
import type { ConnectorService } from '../connectors/framework/service.js';
import { readBudgetSettings, readLegacySelection, shanghaiDayWindow, todayLiveCalls } from '../models/budget-settings.js';
import { BotService } from './service.js';
import type { TestHooks } from '../runtime/pi-adapter.js';
export interface BotRoutine {
  id: string; botId: string; name: string; prompt: string; intervalMinutes?: number; schedule?: RoutineSchedule; revision: number;
  paused: boolean; deleted?: boolean; nextRunAt?: string; lastTaskId?: string; lastError?: string; createdAt?: string; updatedAt?: string;
  source?: RoutineSource;
  /** The form or the bound result selects a single read-only resource. Titles are host-supplied display data. */
  appSource?: AppSource;
  appSourceReceipt?: AppSourceReceipt;
  /** User-selected condition on a recurring Gitee plan. The host supplies the latest check for display. */
  issueWatch?: IssueWatch;
  issueWatchStatus?: IssueWatchStatus;
  issueBlock?: IssueBlock;
  /** The app choice is locked while the plan follows a result whose author chose that source. */
  inheritedAppSource?: true;
  /** Last day the plan runs, Shanghai date YYYY-MM-DD inclusive; after it the plan pauses itself (R2-11). */
  until?: string;
  /** Remind only when a run finds a change; runs with nothing new are kept but do not notify. */
  notifyOnlyOnChange?: boolean;
  /** Set in the user's plan form only. Each eligible reply becomes a separate saved result. */
  saveResults?: boolean;
  /** The goal whose pause stopped this plan (branch); any later pause or resume of the plan clears it. */
  pausedByGoal?: string;
  /** The skill every run follows (R2-05); frozen into each run even if not enabled for the assistant. */
  skillId?: string;
  /**
   * Runs when new mail arrives instead of at set times (R2-19). Such a plan keeps a one-time schedule at its creation
   * time and no nextRunAt, so an older host reads it as a one-time plan already past: never run, never resumed.
   */
  trigger?: MailTrigger;
  /** When the instructions (the user's preferences for its results) were last set; renames and pauses leave it. */
  promptUpdatedAt?: string;
}
/**
 * Frozen into each run, so an issue says which version of the instructions made it. A plan saved before this field
 * has a date only while still at revision 1, since a later revision may have changed its instructions.
 */
const promptVersion = (routine: BotRoutine) => {
  const at = routine.promptUpdatedAt ?? (routine.revision === 1 ? routine.createdAt : undefined);
  return at ? { promptUpdatedAt: at } : {};
};
const UNTIL_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_MS = 86_400_000;
const RECHECK_MS = 1000;
const shanghaiDate = (ms: number) => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
const routineEnded = (until: string) => `已到截止日期 ${until}，计划已自动暂停`;
const ONCE_HAS_NO_END = '一次性计划只运行一次，不需要截止日期';
// Shown on the plan while it waits; the plan page reads it as 等待可用预算 (web/src/task-outcome.ts).
const BUDGET_WAIT = '等待每日模型预算恢复';
const ISSUE_RETRY = '暂时无法核对 Gitee Issue，本次未运行，下次按计划再试。';
const FAILURES_BEFORE_PAUSE = 3;
// A plan's latest runs are among its assistant's latest tasks; a run older than these never decides a pause.
const RECENT_TASKS_SCANNED = 200;
const KEEPS_FAILING = `连续 ${FAILURES_BEFORE_PAUSE} 次没有完成，计划已暂停；打开最近一次运行查看原因，处理后再恢复`;
const RUN_NOW_SKILL_GONE = '计划指定的技能已归档或不存在，请换一个技能或去掉后再运行';
const RUN_NOW_BUDGET = '今天的真实模型请求已用到上限，计划没有运行';
// A one-time plan's latest run is its one run; a manual run would read as that run having happened.
const RUN_NOW_ONCE = '一次性计划会在设定的时间运行，不能提前手动运行';
// Two runs side by side would leave the next "有变化才提醒" run without a finished result to compare against.
const RUN_NOW_BUSY = '这个计划上一次运行还没结束，结束后再运行';
const RUN_NOW_MAIL = '这个计划在新邮件到达时运行；想看哪些邮件会触发，请用“试一下”';
const RUN_NOW_GOAL_PAUSED = '这个计划随目标暂停。请先继续目标，或明确恢复计划后再运行。';
const MAIL_NEEDS_SCHEDULE = '不再按新邮件触发时，请设置执行时间';
/** The inert schedule a mail-triggered plan carries; see BotRoutine.trigger. */
const mailPlaceholder = (at: string): RoutineSchedule => ({ kind: 'once', at });
/** How a plan says when it runs: its folder and filters, or its schedule. */
export const describePlan = (routine: BotRoutine) =>
  routine.trigger ? describeMailTrigger(routine.trigger) : describeSchedule(routine.schedule!);
function validatedSkill(store: ProductStore, value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || store.get<Skill>('skill', value)?.status !== 'active') throw new AppError('技能不存在或已归档', 404);
  return value;
}
const untilNote = (routine: BotRoutine) =>
  `${routine.until ? ` · 截止 ${routine.until}` : ''}${routine.notifyOnlyOnChange ? ' · 有变化才提醒' : ''}`;
const mailFolderNotGranted = (mailbox: string) =>
  `邮箱文件夹「${mailFolderName(mailbox)}」没有授权给这个助手，计划没有保存；请先在助手详情的“连接”里授权这个文件夹`;
const MAIL_OR_SCHEDULE = '一个计划要么按时间运行，要么在新邮件到达时运行，不能同时设置';
const MAIL_ONLY_CREATE_OR_UPDATE = '只有新建或修改计划时才能设置新邮件触发';
const MAIL_UNAVAILABLE = '邮件触发暂不可用';
const MAIL_NEEDS_CARD = '设置或取消新邮件触发需要用户先在确认卡上确认';
/** The model names the folder and filters; the source is the host's to say, as in the plan form. */
const chatTrigger = (trigger: NonNullable<RoutineArguments['trigger']>) => ({ ...trigger, source: MAIL_TRIGGER_SOURCE });
// The model's edit carries only what the user asked to change; an empty end date removes it. A new schedule without a
// trigger returns a mail-triggered plan to running at set times.
function routinePatch(args: RoutineArguments): RoutinePatch {
  return {
    ...(args.name !== undefined ? { name: args.name } : {}),
    ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
    ...(args.schedule !== undefined ? { schedule: args.schedule } : {}),
    ...(args.trigger !== undefined ? { trigger: chatTrigger(args.trigger) } : args.schedule !== undefined ? { trigger: null } : {}),
    ...(args.until !== undefined ? { until: args.until || null } : {}),
    ...(args.notifyOnlyOnChange !== undefined ? { notifyOnlyOnChange: args.notifyOnlyOnChange } : {}),
  };
}
/** A YYYY-MM-DD Shanghai day; a round trip through Date rejects 2026-02-30 and the like, which the pattern lets through. */
export function isShanghaiDay(value: unknown): value is string {
  return typeof value === 'string' && UNTIL_PATTERN.test(value) && Number.isFinite(untilEnds(value)) &&
    shanghaiDate(untilEnds(value) - DAY_MS) === value;
}
function validatedUntil(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isShanghaiDay(value)) throw new AppError('截止日期应为有效的日期（YYYY-MM-DD）');
  if (value < shanghaiDate(Date.now())) throw new AppError('截止日期不能早于今天');
  return value;
}
export const ROUTINE_SOURCE_MISSING = '来源成果不存在或未完成，计划无法按它执行';
/** The result a plan was made from must still be this Bot's finished, non-empty reply. */
export function resolveRoutineSource(store: ProductStore, botId: string, source: RoutineSource): TaskRecord {
  const task = store.get<TaskRecord>('task', source.taskId);
  const page = store.get<Deliverable>('deliverable', deliverableId(source.taskId));
  const content = page?.page?.content ?? task?.response;
  if (!task || task.botId !== botId || task.groupId || (!page?.page && task.status !== 'succeeded')
    || !content?.trim() || task.origin === 'summary') {
    throw new AppError(ROUTINE_SOURCE_MISSING, 409);
  }
  if (page?.page && task.parentTaskId) {
    throw new AppError('交办文档不能作为专业助手私有计划的来源，请在原聊天中查看或下载', 409);
  }
  return page?.page ? { ...task, response: page.page.content, digest: undefined } : task;
}
function validatedSource(store: ProductStore, botId: string, source: RoutineSource | undefined): RoutineSource | undefined {
  if (source === undefined) return undefined;
  if (!source || typeof source !== 'object' || !['snapshot', 'latest'].includes(source.materials)) throw new AppError('来源设置无效');
  const taskId = text(source.taskId, '来源任务', 160); const title = text(source.title, '来源名称', 60);
  const task = resolveRoutineSource(store, botId, { taskId, materials: source.materials, title });
  // A plan already bound keeps running without the request; a new one may not start from a recalled request.
  if (task.messageRecalledAt) throw new AppError('这条成果的请求已撤回，不能据此设置例行任务', 409);
  return { taskId, materials: source.materials, title };
}
export interface LibraryNote {
  id: string; botId: string; title: string; content: string; createdAt: string; revision?: number; updatedAt?: string; fileName?: string;
  document?: LibraryDocument;
  /** Saved from a result (R2-09): which reply and which version it was. */
  fromResult?: { taskId: string; version: number };
}
export type RoutineAction = 'create' | 'list' | 'pause' | 'resume' | 'update' | 'delete';
export interface RoutineArguments {
  action: RoutineAction; routineId?: string; name?: string; prompt?: string; schedule?: RoutineSchedule; expectedRevision?: number;
  until?: string;
  notifyOnlyOnChange?: boolean;
  /** A skill by its name, as users say it; an empty string removes the plan's skill. */
  skillName?: string;
  /** Run when new mail arrives in one of this assistant's granted folders (R2-19), instead of a schedule. */
  trigger?: Omit<MailTrigger, 'source'>;
}
export interface RoutineReceipt { action: RoutineAction; routineId?: string; summary: string; routine?: BotRoutine; list?: BotRoutine[] }
// A model managing plans has no use for resource identities or provider-supplied titles.
const forModel = ({
  appSource: _scope, appSourceReceipt: _receipt, inheritedAppSource: _locked,
  issueWatch: _watch, issueWatchStatus: _status, issueBlock: _block, ...routine
}: BotRoutine) => routine;
/** `source: null` releases a plan from the result it was made from. */
type RoutinePatch = {
  name?: string; prompt?: string; schedule?: RoutineSchedule; source?: RoutineSource | null; until?: string | null;
  appSource?: AppSource | null;
  issueWatch?: IssueWatch | null;
  notifyOnlyOnChange?: boolean; saveResults?: boolean; skillId?: string | null;
  /** `null` returns a mail-triggered plan to a schedule, which the patch must then carry. */
  trigger?: unknown;
};
type RoutineCreate = {
  name: string; prompt: string; intervalMinutes?: number; schedule?: RoutineSchedule; requestId: string; source?: RoutineSource;
  until?: string; notifyOnlyOnChange?: boolean; saveResults?: boolean; skillId?: string; skillName?: string; trigger?: unknown;
  goal?: RoutineGoalChoice; appSource?: AppSource; issueWatch?: IssueWatch;
};
/** Product schedule/knowledge ownership stays outside Pi; admitted runs recover through Pi. */
export class WorkspaceService {
  lastTickAt: Date | null = null;
  // Per plan, the latest run and revision already checked for three failures in a row (memory only: a restart
  // checks once more).
  private failuresChecked = new Map<string, string>();
  private wake = new SchedulerWake(() => this.tick());
  private unsubscribe: () => void;
  private latestRuns = new Set<string>();
  get nextWakeAt() { return this.wake.nextWakeAt; }
  /** Set once the connectors exist. Both share the host tick. */
  mailTriggers?: MailTriggerService;
  issueWatches?: IssueWatchService;
  constructor(
    private store: ProductStore,
    private tasks: TaskService,
    private bots: BotService,
    private hooks: TestHooks = {},
    private isLive: () => boolean = () => false,
    private modelAvailability?: () => ModelAvailability,
  ) {
    // Preserve the startup catch-up tick and let connector recovery finish before the first mail check.
    this.wake.at(Date.now() + RECHECK_MS);
    this.unsubscribe = store.onEvent(events => {
      for (const event of events) {
        if (event.type === 'routine.updated') {
          // A newly created/retimed one-off can be due before the normal post-edit recheck.
          const id = event.data.routineId;
          if (typeof id === 'string' && !event.data.paused && !event.data.deleted) {
            const routine = store.get<BotRoutine>('bot-routine', id);
            const due = Date.parse(routine?.nextRunAt ?? '');
            if (!routine?.trigger && due > Date.now()) this.wake.at(due);
          }
        } else if (event.type === 'task.updated') {
          if (!event.taskId || !this.latestRuns.has(event.taskId) || event.data.status === 'running') continue;
        } else if (event.type !== 'bot.updated' && event.type !== 'settings.updated') continue;
        this.wake.at(Date.now() + RECHECK_MS);
      }
    });
  }
  private normalized(record: BotRoutine): BotRoutine {
    return { ...record, revision: record.revision ?? 1, schedule: record.schedule ?? validateSchedule({ kind: 'interval', intervalMinutes: record.intervalMinutes }) };
  }
  private list(botId: string) {
    return this.store
      .listWhere<BotRoutine>('bot-routine', { botId })
      .filter(x => !x.deleted)
      .map(x => this.normalized(x));
  }
  /** The end date, reminder and skill a receipt names. */
  private planNote(routine: BotRoutine): string {
    const skill = routine.skillId ? this.store.get<Skill>('skill', routine.skillId) : undefined;
    return `${untilNote(routine)}${skill ? ` · 按技能《${skill.name}》` : ''}`;
  }
  private createSkill(skillName?: string): { skillId?: string } {
    const { skillId } = this.skillArgs(skillName);
    return skillId ? { skillId } : {};
  }
  /** The model names a skill as the user does; an empty name removes the plan's skill. */
  private skillArgs(skillName?: string): { skillId?: string | null } {
    if (skillName === undefined) return {};
    const name = skillName.trim();
    if (!name) return { skillId: null };
    const skill = this.store.list<Skill>('skill').find(item => item.status === 'active' && item.name === name);
    if (!skill) throw new AppError(`没有名为《${name}》的技能`, 404);
    return { skillId: skill.skillId };
  }
  private routine(botId: string, id: string): BotRoutine {
    this.bots.get(botId); const record = this.store.get<BotRoutine>('bot-routine', id);
    if (!record || record.botId !== botId || record.deleted) throw new AppError('计划不存在', 404);
    return this.normalized(record);
  }
  private requireActive(botId: string) { if (this.bots.get(botId).status !== 'active') throw new AppError('请先恢复归档 Bot', 409); }
  private preparedSchedule(input: unknown) {
    const schedule = validateSchedule(input);
    if (schedule.kind === 'once' && Date.parse(schedule.at) <= Date.now()) throw new AppError('一次性任务时间必须在未来');
    return schedule;
  }
  /**
   * Why a plan change asked for in chat cannot watch the folder it names, if it cannot. Checked when the card is
   * proposed and again when it is confirmed: a folder granted then may have been revoked since.
   */
  mailTriggerProblem(botId: string, args: RoutineArguments): string | undefined {
    if (args.trigger === undefined) return undefined;
    if (args.action !== 'create' && args.action !== 'update') return MAIL_ONLY_CREATE_OR_UPDATE;
    if (args.schedule !== undefined) return MAIL_OR_SCHEDULE;
    if (args.action === 'update' && args.routineId) {
      const plan = this.store.get<BotRoutine>('bot-routine', args.routineId);
      if (plan?.botId === botId && routineAppSource(this.store, plan)) return APP_SOURCE_OR_MAIL;
    }
    let trigger: MailTrigger;
    try {
      trigger = validateMailTrigger(chatTrigger(args.trigger));
    } catch (error) {
      if (error instanceof AppError) return error.message;
      throw error;
    }
    if (!this.mailTriggers) return MAIL_UNAVAILABLE;
    return this.mailTriggers.granted(botId, trigger.mailbox) ? undefined : mailFolderNotGranted(trigger.mailbox);
  }
  private requireMailTrigger(botId: string, args: RoutineArguments) {
    const problem = this.mailTriggerProblem(botId, args);
    if (problem) throw new AppError(problem, 409);
  }
  /** An edit that gives a mail plan a schedule stops it waiting for mail; the user sees that on a card first. */
  leavesMail(botId: string, args: RoutineArguments): boolean {
    if (args.action !== 'update' || args.schedule === undefined || args.trigger !== undefined || !args.routineId) return false;
    const record = this.store.get<BotRoutine>('bot-routine', args.routineId);
    return record?.botId === botId && record.trigger !== undefined;
  }
  details(botId: string, computer?: Record<string, unknown>) {
    this.bots.get(botId);
    return {
      routines: this.list(botId).map(routine => {
        const mailStatus = routine.trigger ? this.mailTriggers?.status(routine.id) : undefined;
        return mailStatus ? { ...routine, mailStatus } : withIssueStatus(this.store, routine);
      }),
      // Document notes can hold 60,000 characters; lists carry a preview and the single-note read has the rest.
      library: this.store.listWhere<LibraryNote>('bot-library', { botId }).map(note =>
        note.document ? { ...note, content: note.content.slice(0, LIBRARY_PREVIEW_CHARACTERS) } : note
      ),
      computer: computer ?? {
        connected: true,
        hostLabel: hostname(),
        deviceLabel: '当前浏览器',
        persistent: true,
        capabilities: ['共享 Bot 与聊天记录', '后台任务恢复', '站内定时任务'],
        automation: false,
      },
    };
  }
  /** Resolve inside the save transaction. A plan stores no other grants and never trusts a client-supplied receipt. */
  private appBinding(
    botId: string, source?: RoutineSource, requested?: AppSource | null, trigger?: MailTrigger,
  ): Pick<BotRoutine, 'appSource' | 'appSourceReceipt' | 'inheritedAppSource'> {
    const inherited = routineAppSource(this.store, { source });
    const appSource = inheritAppSource(requested, inherited);
    if (!appSource) return {};
    if (trigger) throw new AppError(APP_SOURCE_OR_MAIL, 409);
    const { appSourceReceipt } = this.tasks.freezeConnectorContext(botId, appSource);
    return { appSource, appSourceReceipt, ...(inherited ? { inheritedAppSource: true as const } : {}) };
  }
  private prepareRoutine(
    botId: string,
    input: {
      name: string; prompt: string; schedule?: RoutineSchedule; intervalMinutes?: number; source?: RoutineSource; until?: string;
      notifyOnlyOnChange?: boolean; saveResults?: boolean; skillId?: string; trigger?: unknown; appSource?: AppSource;
      issueWatch?: IssueWatch;
    }
  ) {
    this.requireActive(botId);
    if (this.list(botId).length >= 100) throw new AppError('每位助手最多保留 100 项计划，请先删除不再需要的计划');
    const name = text(input.name, '计划名称', PLAN_NAME_MAX);
    const prompt = text(input.prompt, '任务内容', PLAN_PROMPT_MAX);
    const now = new Date().toISOString();
    const trigger = input.trigger === undefined ? undefined : validateMailTrigger(input.trigger);
    const schedule = trigger
      ? mailPlaceholder(now)
      : this.preparedSchedule(input.schedule ?? { kind: 'interval', intervalMinutes: input.intervalMinutes });
    const source = validatedSource(this.store, botId, input.source);
    const until = validatedUntil(input.until);
    if (until && !trigger && schedule.kind === 'once') throw new AppError(ONCE_HAS_NO_END);
    const skillId = validatedSkill(this.store, input.skillId);
    const record: BotRoutine = { id: randomUUID(), botId, name, prompt, schedule, revision: 1,
      ...(schedule.kind === 'interval' ? { intervalMinutes: schedule.intervalMinutes } : {}), paused: false,
      ...(source ? { source } : {}), ...(until ? { until } : {}),
      ...this.appBinding(botId, source, input.appSource, trigger),
      ...(input.notifyOnlyOnChange === true ? { notifyOnlyOnChange: true } : {}), ...(skillId ? { skillId } : {}),
      ...(input.saveResults === true ? { saveResults: true } : {}),
      ...(trigger ? { trigger } : { nextRunAt: nextOccurrence(schedule, Date.now()) }), createdAt: now, updatedAt: now,
      promptUpdatedAt: now };
    if (input.issueWatch !== undefined) record.issueWatch = validatedIssueWatch(input.issueWatch, record.appSource, schedule);
    return record;
  }
  /** Only the explicit form can opt in to one state-only read before a new plan is saved. */
  async createFromForm(botId: string, input: RoutineCreate & { checkOnSave?: boolean }) {
    if (!input.checkOnSave) return this.createRoutine(botId, input);
    text(input.requestId, '请求标识', 160);
    if (this.store.onceResult(`routine:${input.requestId}`)) return this.saveRoutine(botId, input, undefined, 'replay');
    if (!input.appSource || !input.issueWatch || !this.issueWatches) {
      throw new AppError('首次核对需要选择一个 Gitee 仓库和 Issue。');
    }
    const draft = this.prepareRoutine(botId, input);
    // No database transaction spans a network call. Save validates the form and its grants again.
    return this.issueWatches.initial(input.requestId, draft, check => this.saveRoutine(botId, input, undefined, check));
  }
  createRoutine(
    botId: string,
    input: RoutineCreate,
    /** Checked inside the once, so a replay of a plan already made returns it whatever changed since. */
    admit: () => void = () => undefined
  ) {
    return this.saveRoutine(botId, input, admit);
  }
  private saveRoutine(
    botId: string, input: RoutineCreate, admit?: () => void, initial?: IssueCheck | 'replay',
  ) {
    text(input.requestId, '请求标识', 160);
    // Validation and wall-clock checks happen only for the original operation, never its replay.
    const signature = {
      botId, name: input.name, prompt: input.prompt, schedule: input.schedule, minutes: input.intervalMinutes, source: input.source,
      ...(input.appSource !== undefined ? { appSource: input.appSource } : {}),
      ...(input.issueWatch !== undefined ? { issueWatch: input.issueWatch } : {}),
      ...(initial ? { checkOnSave: true } : {}),
      ...(input.trigger !== undefined ? { trigger: input.trigger } : {}),
      ...(input.until !== undefined ? { until: input.until } : {}),
      ...(input.notifyOnlyOnChange !== undefined ? { notifyOnlyOnChange: input.notifyOnlyOnChange } : {}),
      ...(input.saveResults !== undefined ? { saveResults: input.saveResults } : {}),
      ...(input.goal ? { goal: { goalId: input.goal.goalId, expectedRevision: input.goal.expectedRevision } } : {}),
      ...(input.skillId !== undefined ? { skillId: input.skillId } : {}),
      ...(input.skillName !== undefined ? { skillName: input.skillName } : {}),
    };
    // A name resolves inside the once: a replay after the skill was renamed or archived returns the plan it made.
    return this.store.once(`routine:${input.requestId}`, JSON.stringify(signature), () => {
      if (initial === 'replay') throw new AppError('计划回执已变化，请先刷新计划列表。', 409);
      admit?.();
      const skill = input.skillName !== undefined ? this.createSkill(input.skillName) : {};
      const routine = this.prepareRoutine(botId, { ...input, ...skill });
      this.store.put('bot-routine', routine.id, routine);
      if (input.goal) this.linkNewRoutine(routine, input.goal);
      if (initial) {
        recordIssueCheck(this.store, routine.id, initial);
        return withIssueStatus(this.store, routine);
      }
      return routine;
    });
  }
  /** Inside the create receipt. The plan is brand new, so no other goal can already own or pause it. */
  private linkNewRoutine(routine: BotRoutine, { goalId, expectedRevision }: RoutineGoalChoice) {
    const goal = this.store.get<Goal>(GOAL_KIND, goalId);
    if (!goal || goal.botId !== routine.botId) throw new AppError('找不到这个助手的目标。计划未创建，请重新选择。', 404);
    if (goal.status !== 'active' || goal.revision !== expectedRevision) {
      throw new AppError('目标已变化。计划未创建，请重新选择进行中的目标。', 409);
    }
    const linked: Goal = {
      ...goal, routineIds: [...(goal.routineIds ?? []), routine.id],
      revision: goal.revision + 1, updatedAt: new Date().toISOString(),
    };
    this.store.put(GOAL_KIND, goalId, linked);
  }
  private updateInternal(botId: string, id: string, patch: RoutinePatch, expectedRevision: number) {
    this.requireActive(botId); const record = this.routine(botId, id);
    if (!Number.isInteger(expectedRevision) || record.revision !== expectedRevision) throw new AppError('计划版本已更新，请重新读取后再修改', 409);
    const editable = [
      'name', 'prompt', 'schedule', 'source', 'appSource', 'issueWatch', 'until', 'notifyOnlyOnChange', 'saveResults', 'skillId', 'trigger',
    ];
    if (!patch || !Object.keys(patch).length || Object.keys(patch).some(key => !editable.includes(key))) throw new AppError('计划修改内容无效');
    const trigger = 'trigger' in patch ? (patch.trigger ? validateMailTrigger(patch.trigger) : undefined) : record.trigger;
    if (record.trigger && !trigger && !patch.schedule) throw new AppError(MAIL_NEEDS_SCHEDULE);
    // The editor sends the entire form. Recomputing an unchanged schedule can postpone a due or budget-blocked run.
    const requested = !trigger && 'schedule' in patch ? validateSchedule(patch.schedule) : undefined;
    const retime = requested && (Boolean(record.trigger)
      || JSON.stringify(requested) !== JSON.stringify(validateSchedule(record.schedule)));
    const schedule = trigger
      ? (record.trigger ? record.schedule! : mailPlaceholder(new Date().toISOString()))
      : retime ? this.preparedSchedule(requested) : record.schedule!;
    const source = 'source' in patch ? validatedSource(this.store, botId, patch.source ?? undefined) : record.source;
    // Detaching a result never implies the user chose to remove the app restriction.
    const requestedApp = patch.appSource === undefined ? routineAppSource(this.store, record) : patch.appSource;
    const binding = this.appBinding(botId, source, requestedApp, trigger);
    const changedApp = !sameAppSource(record.appSource, binding.appSource);
    if (record.issueWatch && changedApp && patch.issueWatch === undefined) {
      throw new AppError('仓库或账号已变化，请重新指定 Gitee Issue 或明确取消跟进。', 409);
    }
    const watch = patch.issueWatch === undefined ? record.issueWatch : patch.issueWatch;
    const issueWatch = watch == null ? undefined : validatedIssueWatch(watch, binding.appSource, schedule);
    const changedWatch = record.issueWatch?.number !== issueWatch?.number || (issueWatch !== undefined && changedApp);
    if (record.issueWatch && changedWatch) forgetIssueCheck(this.store, id);
    // An unchanged end date is kept as it is: renaming a plan that already ended must not fail on its old date.
    const until = !('until' in patch) || patch.until === record.until ? record.until : validatedUntil(patch.until);
    if (until && !trigger && schedule.kind === 'once') throw new AppError(ONCE_HAS_NO_END);
    // A plan watching another folder, or none, starts again from that folder's current end.
    if (trigger?.mailbox !== record.trigger?.mailbox) this.mailTriggers?.forget(id);
    const kept: BotRoutine = { ...record };
    // A new watch can establish its baseline even if the previous plan was budget-blocked.
    if (changedWatch && !record.paused) delete kept.lastError;
    delete kept.source;
    delete kept.appSource;
    delete kept.appSourceReceipt;
    delete kept.issueWatch;
    delete kept.inheritedAppSource;
    delete kept.until;
    delete kept.trigger;
    if (trigger) delete kept.nextRunAt;
    const onlyChanges = 'notifyOnlyOnChange' in patch ? patch.notifyOnlyOnChange === true : record.notifyOnlyOnChange === true;
    delete kept.notifyOnlyOnChange;
    if (patch.saveResults === true) kept.saveResults = true;
    else if (patch.saveResults === false) delete kept.saveResults;
    // An unchanged skill is kept as it is, so a plan paused for an archived skill can still be renamed.
    const skillId = !('skillId' in patch) || patch.skillId === record.skillId ? record.skillId : validatedSkill(this.store, patch.skillId);
    delete kept.skillId;
    const prompt = patch.prompt !== undefined ? text(patch.prompt, '任务内容', PLAN_PROMPT_MAX) : record.prompt;
    const updatedAt = new Date().toISOString();
    const next: BotRoutine = { ...kept, ...(patch.name !== undefined ? { name: text(patch.name, '计划名称', PLAN_NAME_MAX) } : {}),
      prompt, ...(prompt !== record.prompt ? { promptUpdatedAt: updatedAt } : {}),
      schedule, ...(source ? { source } : {}), ...binding, ...(issueWatch ? { issueWatch } : {}),
      ...(until ? { until } : {}), ...(onlyChanges ? { notifyOnlyOnChange: true } : {}), ...(skillId ? { skillId } : {}),
      intervalMinutes: schedule.kind === 'interval' ? schedule.intervalMinutes : undefined,
      ...(trigger ? { trigger } : {}),
      ...(retime ? { nextRunAt: nextOccurrence(schedule, Date.now()) } : {}),
      revision: record.revision + 1, updatedAt };
    this.store.put('bot-routine', id, next); return withIssueStatus(this.store, next);
  }
  updateRoutine(botId: string, id: string, patch: RoutinePatch, expectedRevision: number) { return this.store.transaction(() => this.updateInternal(botId, id, patch, expectedRevision)); }
  private stateInternal(botId: string, id: string, paused: boolean, options: {
    goalId?: string; expectedRevision?: number; recoveredSource?: AppSource;
  } = {}) {
    const record = this.routine(botId, id); if (typeof paused !== 'boolean') throw new AppError('计划状态无效');
    const { goalId, expectedRevision } = options;
    if (expectedRevision !== undefined && record.revision !== expectedRevision) {
      throw new AppError('计划已更新，请重新查看后再操作。', 409);
    }
    if (!paused) this.requireActive(botId);
    if (record.paused === paused && (goalId !== undefined || record.pausedByGoal === undefined)) return withIssueStatus(this.store, record);
    if (!paused && record.until && Date.now() >= untilEnds(record.until)) {
      throw new AppError('计划已过截止日期，请先修改或去掉截止日期再恢复', 409);
    }
    if (!paused && record.skillId && !skillActive(this.store, record.skillId)) throw new AppError(SKILL_GONE, 409);
    if (!paused && record.issueWatch && !options.recoveredSource && this.store.get(ISSUE_BLOCK, id)) {
      throw new AppError('请先在计划中核对授权并试读原 Issue，再确认恢复。', 409);
    }
    const binding = paused ? {} : this.appBinding(botId, record.source, options.recoveredSource ?? record.appSource, record.trigger);
    const nextRunAt = paused || record.trigger ? record.nextRunAt
      : options.recoveredSource ? new Date().toISOString() : nextOccurrence(record.schedule!, Date.now());
    if (!paused && !nextRunAt && !record.trigger) throw new AppError('一次性任务时间已过，请修改时间后再恢复');
    // Mail that arrived while paused (or while the grant was gone) does not run the plan after it resumes.
    if (!paused && record.trigger) this.mailTriggers?.forget(id);
    // The user's own pause or resume replaces whatever the plan last said about itself (budget wait, auto-pause).
    const next = {
      ...record, ...binding, paused, nextRunAt, lastError: undefined, revision: record.revision + 1, updatedAt: new Date().toISOString(),
      pausedByGoal: paused ? goalId : undefined,
    };
    this.store.put('bot-routine', id, next); return withIssueStatus(this.store, next);
  }
  /** The next runs of every assistant's active plans, soonest first. */
  upcomingPlans(): UpcomingPlan[] {
    // Plans of every assistant are wanted, so the kind is read once and filtered here.
    const plans = this.store.list<BotRoutine>('bot-routine');
    // Looked up from the list rather than one by one, so a plan left behind by a missing assistant cannot fail the inbox.
    const active = new Set(this.bots.list().filter(bot => bot.status === 'active').map(bot => bot.botId));
    return plans
      .filter(plan => !plan.deleted && !plan.paused && !plan.trigger)
      .filter(plan => Number.isFinite(Date.parse(plan.nextRunAt ?? '')) && active.has(plan.botId))
      .sort((a, b) => Date.parse(a.nextRunAt!) - Date.parse(b.nextRunAt!))
      .slice(0, UPCOMING_PLANS)
      .map(plan => ({
        botId: plan.botId, routineId: plan.id, routineName: plan.name, at: plan.nextRunAt!,
        ...(plan.issueWatch ? { issueWatch: plan.issueWatch } : {}),
      }));
  }

  /** The plan stops itself and says why; a new revision so no admission made before the pause can still run. */
  private pauseWith(stored: BotRoutine, reason: string) {
    this.store.put('bot-routine', stored.id, {
      ...stored, paused: true, lastError: reason, revision: (stored.revision ?? 1) + 1, updatedAt: new Date().toISOString(),
    });
  }

  /** True the first time a plan's latest run and revision are seen, so a failed plan is not re-scanned every tick. */
  private failureUnchecked(routine: BotRoutine): boolean {
    const key = `${routine.lastTaskId}:${routine.revision ?? 1}`;
    if (this.failuresChecked.get(routine.id) === key) return false;
    this.failuresChecked.set(routine.id, key);
    return true;
  }

  /** A skip note outlives its reason once the run it waited for ends; a plan it paused keeps the note as its reason. */
  private clearStaleSkip(stored: BotRoutine): BotRoutine {
    if (stored.deleted || stored.paused || stored.lastError !== PREVIOUS_STILL_RUNNING || this.lastRunBusy(stored)) return stored;
    const cleared = { ...stored, lastError: undefined, updatedAt: new Date().toISOString() };
    this.store.put('bot-routine', stored.id, cleared);
    return cleared;
  }

  /** The plan's latest run has not ended; a command card it waits on can keep it going for days. */
  private lastRunBusy(routine: BotRoutine): boolean {
    const last = routine.lastTaskId ? this.store.get<TaskRecord>('task', routine.lastTaskId) : undefined;
    return routineRunBusy(last);
  }

  /** A skipped occurrence advances on the same schedule as a run. Only admission replaces the latest task. */
  private advanceOccurrence(routine: BotRoutine, now: number, reason?: string) {
    const nextRunAt = nextOccurrence(routine.schedule!, now);
    const ended = routine.until !== undefined && nextRunAt !== undefined && Date.parse(nextRunAt) >= untilEnds(routine.until);
    this.store.put('bot-routine', routine.id, {
      ...routine, nextRunAt, paused: nextRunAt === undefined || ended,
      lastError: ended ? routineEnded(routine.until!) : reason, updatedAt: new Date().toISOString(),
    });
  }

  private lastRunFailed(routine: BotRoutine): boolean {
    const last = routine.lastTaskId ? this.store.get<TaskRecord>('task', routine.lastTaskId) : undefined;
    return last?.status === 'failed' || (last?.status === 'succeeded' && !last.response?.trim());
  }

  /**
   * The plan's last runs at this revision all ended without a reply. Resuming or editing the plan bumps its revision,
   * so the count starts again; cancelled runs say nothing about whether the plan works and are skipped. Only the
   * assistant's latest tasks are looked at, so a plan on a very busy assistant may run longer before pausing.
   */
  private failedInARow(routine: BotRoutine): boolean {
    const runs = this.store
      .listWhere<TaskRecord>('task', {
        botId: routine.botId, status: ['succeeded', 'failed'], order: 'desc', limit: RECENT_TASKS_SCANNED,
      })
      .filter(task => task.routineExecution?.routineId === routine.id && task.routineExecution.revision === routine.revision)
      .slice(-FAILURES_BEFORE_PAUSE);
    // An empty reply counts as not done, as in the inbox and the notification.
    return runs.length === FAILURES_BEFORE_PAUSE && runs.every(task => task.status === 'failed' || !task.response?.trim());
  }

  /** A live model (or the older ChatGPT selection) has used today's request limit; simulation never runs out. */
  private liveBudgetSpent(now: number): boolean {
    const live = this.isLive() || readLegacySelection(this.store)?.mode === 'chatgpt';
    return live && todayLiveCalls(this.store, now) >= readBudgetSettings(this.store).dailyLiveRequests;
  }

  /**
   * 运行一次: the plan's task, admitted now through the same path as a due run (skill, source, change baseline), and
   * kept as the plan's latest run. The schedule, its revision and a pause are left as they are.
   */
  runRoutineNow(botId: string, id: string, requestId: string, expectedRevision?: number): TaskRecord {
    const request = text(requestId, '请求标识', 160);
    const routine = this.routine(botId, id);
    return this.tasks.send(botId, routine.prompt, `routine-now:${routine.id}:${request}`, {
      // Checked at first admission only, so a retry of an admitted request gets that task back.
      guard: () => {
        this.requireActive(botId);
        const current = this.routine(botId, id);
        if (expectedRevision !== undefined && current.revision !== expectedRevision) {
          throw new AppError('计划已更新，请返回详情重新打开后再运行。', 409);
        }
        const goal = current.pausedByGoal ? this.store.get<Goal>(GOAL_KIND, current.pausedByGoal) : undefined;
        if (current.paused && goal?.status === 'paused' && goal.botId === botId && goal.routineIds?.includes(id)) {
          throw new AppError(RUN_NOW_GOAL_PAUSED, 409);
        }
        if (routine.trigger) throw new AppError(RUN_NOW_MAIL, 409);
        if (routine.schedule?.kind === 'once') throw new AppError(RUN_NOW_ONCE, 409);
        if (routine.skillId && !skillActive(this.store, routine.skillId)) throw new AppError(RUN_NOW_SKILL_GONE, 409);
        if (this.lastRunBusy(routine)) throw new AppError(RUN_NOW_BUSY, 409);
        if (this.liveBudgetSpent(Date.now())) throw new AppError(RUN_NOW_BUDGET, 429);
      },
      origin: 'routine',
      expectedRoutineRevision: expectedRevision,
      routineExecution: {
        routineId: routine.id, routineName: routine.name, scheduledAt: new Date().toISOString(), revision: routine.revision,
        manual: true, ...promptVersion(routine),
        ...(routine.notifyOnlyOnChange ? { onlyChanges: true } : {}), ...(routine.skillId ? { skillId: routine.skillId } : {}),
      },
      onAdmitted: task => {
        const stored = this.store.get<BotRoutine>('bot-routine', routine.id);
        if (stored && !stored.deleted) {
          this.store.put('bot-routine', routine.id, { ...stored, lastTaskId: task.taskId, updatedAt: new Date().toISOString() });
        }
      },
    });
  }
  /** 试一下: which of the folder's latest mails would start the plan; nothing is saved or run. */
  async dryRunRoutine(botId: string, id: string) {
    const routine = this.routine(botId, id);
    if (!this.mailTriggers) throw new AppError(MAIL_UNAVAILABLE, 503);
    return this.mailTriggers.dryRun(routine);
  }
  /** Establish a starting point or preview the latest state without consuming a change or moving the schedule. */
  async checkIssueNow(botId: string, id: string, expectedRevision: number) {
    const routine = this.routine(botId, id);
    if (routine.revision !== expectedRevision || routine.paused || !routine.issueWatch || !this.issueWatches) {
      throw new AppError('请确认计划仍在跟进 Gitee Issue 并刷新后重试。', 409);
    }
    await this.issueWatches.check(routine, (latest, check) => this.store.transaction(() => {
      recordIssueCheck(this.store, id, check);
      this.store.put('bot-routine', id, {
        ...latest, updatedAt: check.checkedAt, lastError: latest.lastError === ISSUE_RETRY ? undefined : latest.lastError,
      });
    }));
    return withIssueStatus(this.store, this.routine(botId, id));
  }
  /** Restore only the reviewed binding. Leave a due occurrence for crash recovery before admitting a change. */
  async recoverIssue(botId: string, id: string, input: IssueRecovery) {
    this.requireActive(botId);
    const routine = this.routine(botId, id);
    if (!routine.issueWatch || !this.issueWatches || this.lastRunBusy(routine)) throw new AppError('请先查看最新计划。', 409);
    if (routine.until && Date.now() >= untilEnds(routine.until)) throw new AppError('计划已过截止日期，请先修改截止日期。', 409);
    if (input.appSource) this.appBinding(botId, routine.source, input.appSource, routine.trigger);
    return this.issueWatches.recover(routine, input, (latest, recoveredSource, check) => {
      this.store.transaction(() => {
        this.stateInternal(botId, id, false, { expectedRevision: latest.revision, recoveredSource });
        forgetIssueCheck(this.store, id);
        recordIssueCheck(this.store, id, check);
      });
      this.runDue(this.routine(botId, id), Date.now(), check);
      return withIssueStatus(this.store, this.routine(botId, id));
    });
  }
  setRoutine(botId: string, id: string, paused: boolean, expectedRevision?: number) {
    return this.store.transaction(() => this.stateInternal(botId, id, paused, { expectedRevision }));
  }
  /** For a caller already in a transaction: a goal pausing or resuming its plans with its own state change. */
  /** A goal's own pause marks the plan, so resuming the goal can tell its pauses from the user's. */
  setRoutineInTransaction(botId: string, id: string, paused: boolean, goalId?: string) {
    return this.stateInternal(botId, id, paused, { goalId });
  }
  private deleteInternal(botId: string, id: string, expectedRevision?: number) {
    const record = this.routine(botId, id); if (expectedRevision !== undefined && (!Number.isInteger(expectedRevision) || record.revision !== expectedRevision)) throw new AppError('计划版本已更新，请重新读取后再删除', 409); const next = { ...record, paused: true, deleted: true, revision: record.revision + 1, updatedAt: new Date().toISOString() };
    if (record.issueWatch) forgetIssueCheck(this.store, id);
    this.store.put('bot-routine', id, next); return next;
  }
  deleteRoutine(botId: string, id: string, expectedRevision?: number) { return this.store.transaction(() => this.deleteInternal(botId, id, expectedRevision)); }
  applyRoutineAction(
    botId: string,
    args: RoutineArguments,
    requestId: string
  ): { routineId?: string; summary: string } {
    // The folder must be granted when the card is confirmed; a replay of a confirmation already applied is not re-checked.
    if (args.action === 'create') {
      const routine = this.createRoutine(botId, {
        name: args.name!,
        prompt: args.prompt!,
        schedule: args.schedule,
        ...(args.trigger !== undefined ? { trigger: chatTrigger(args.trigger) } : {}),
        ...(args.until !== undefined ? { until: args.until } : {}),
        ...(args.notifyOnlyOnChange !== undefined ? { notifyOnlyOnChange: args.notifyOnlyOnChange } : {}),
        ...(args.skillName !== undefined ? { skillName: args.skillName } : {}),
        requestId,
      }, () => this.requireMailTrigger(botId, args));
      return {
        routineId: routine.id,
        summary: `已创建「${routine.name}」：${describePlan(routine)}${this.planNote(routine)}`,
      };
    }
    if (args.action === 'update') {
      const routineId = text(args.routineId, '计划标识', 160);
      const patch = { ...routinePatch(args), ...this.skillArgs(args.skillName) };
      const routine = this.store.transaction(() => {
        this.requireMailTrigger(botId, args);
        return this.updateInternal(botId, routineId, patch, args.expectedRevision!);
      });
      return {
        routineId,
        summary: `已修改「${routine.name}」：${describePlan(routine)}${this.planNote(routine)}`,
      };
    }
    if (args.action === 'pause' || args.action === 'resume') {
      const routineId = text(args.routineId, '计划标识', 160);
      const routine = this.setRoutine(botId, routineId, args.action === 'pause', args.expectedRevision);
      return {
        routineId,
        summary: `已${args.action === 'pause' ? '暂停' : '恢复'}「${routine.name}」`,
      };
    }
    if (args.action === 'delete') {
      const routineId = text(args.routineId, '计划标识', 160);
      const routine = this.deleteRoutine(botId, routineId, args.expectedRevision);
      return {
        routineId,
        summary: `已删除「${routine.name}」`,
      };
    }
    throw new AppError('不支持的计划操作');
  }
  executeForTask(taskId: string, args: RoutineArguments): RoutineReceipt {
    const original = this.tasks.get(taskId);
    return this.store.once(`routine-for-task:${taskId}`, JSON.stringify({ taskId, botId: original.botId, prompt: original.prompt }), () => {
      const task = this.tasks.get(taskId); const bot = this.bots.get(task.botId);
      if (!['queued', 'running'].includes(task.status) || task.cancellationPending || bot.status !== 'active' || task.botSnapshot.ownerId !== bot.ownerId) throw new AppError('任务已停止或助手不可用', 409);
      if (task.appSource || (task.origin && task.origin !== 'chat') || routineIntent(task.prompt) !== args.action) {
        throw new AppError('用户未授权这项计划操作', 403);
      }
      // Watching a mailbox, or no longer watching it, is only ever changed through a confirmation card.
      if (args.trigger !== undefined || this.leavesMail(bot.botId, args)) throw new AppError(MAIL_NEEDS_CARD, 409);
      let receipt: RoutineReceipt;
      if (args.action === 'list') {
        const list = this.list(bot.botId).map(forModel);
        const lines = list.map(r => `「${r.name}」：${describePlan(r)} · ${r.paused ? '已暂停' : '运行中'}`);
        receipt = { action: 'list', list, summary: list.length ? lines.join('\n') : '当前没有计划' };
      }
      else if (args.action === 'create') {
        const routine = this.prepareRoutine(bot.botId, {
          name: args.name!, prompt: args.prompt!, schedule: args.schedule, ...(args.until !== undefined ? { until: args.until } : {}),
          ...(args.notifyOnlyOnChange !== undefined ? { notifyOnlyOnChange: args.notifyOnlyOnChange } : {}),
          ...this.createSkill(args.skillName),
        });
        this.store.put('bot-routine', routine.id, routine);
        receipt = {
          action: 'create', routineId: routine.id, routine,
          summary: `已创建「${routine.name}」：${describePlan(routine)}${this.planNote(routine)}`,
        };
      } else {
        const routineId = text(args.routineId, '计划标识', 160); const record = this.routine(bot.botId, routineId);
        const context = task.routineContext;
        const candidate = context?.find(x => x.id === routineId);
        if (!candidate) throw new AppError('只能操作本次任务已读取的计划，请重新查询', 409);
        const explicitIds = context!.filter(x => task.prompt.includes(x.id));
        if (explicitIds.length) {
          if (explicitIds.length !== 1 || explicitIds[0].id !== routineId) throw new AppError('计划标识与用户指定的目标不一致，请明确一个计划', 403);
        } else {
          const named = context!.filter(x => x.name.trim() && task.prompt.includes(x.name.trim()));
          // Longer full names subsume shorter names inside them, while duplicate names remain ambiguous.
          const targets = named.filter(x => !named.some(y => y.name.trim().length > x.name.trim().length && y.name.includes(x.name.trim())));
          if (!targets.length && !singleRoutineReference(task.prompt)) throw new AppError('指定的计划名称不存在，请明确已有计划',409);
          if (targets.length > 1 || (!targets.length && context!.length > 1)) throw new AppError('有多个可能的计划，请明确唯一名称或计划标识', 409);
          if (targets.length === 1 && targets[0].id !== routineId) throw new AppError('计划标识与用户指定的名称不一致', 403);
        }
        if ((candidate.revision ?? 1) !== record.revision) throw new AppError('计划版本已更新，请重新读取后再操作', 409);
        let routine: BotRoutine;
        if (args.action === 'update') {
          const patch = { ...routinePatch(args), ...this.skillArgs(args.skillName) };
          routine = this.updateInternal(bot.botId, routineId, patch, args.expectedRevision!);
        }
        else if (args.action === 'pause' || args.action === 'resume') routine = this.stateInternal(bot.botId, routineId, args.action === 'pause');
        else if (args.action === 'delete') routine = this.deleteInternal(bot.botId, routineId);
        else throw new AppError('计划操作无效');
        const verb = { update: '修改', pause: '暂停', resume: '恢复', delete: '删除' }[args.action];
        const detail = args.action === 'update'
          ? `：${describePlan(routine)} · ${routine.paused ? '已暂停' : '运行中'}${this.planNote(routine)}`
          : '';
        receipt = { action: args.action, routineId, routine: forModel(routine), summary: `已${verb}「${routine.name}」${detail}` };
      }
      this.tasks.patch(taskId, { routineResult: { action: receipt.action, routineId: receipt.routineId, summary: receipt.summary } } as Partial<TaskRecord>);
      return receipt;
    });
  }
  addLibrary(botId: string, input: { title: string; content: string; requestId: string }) {
    this.bots.get(botId); const title = text(input.title, '资料名称', 120); const content = text(input.content, '资料内容', 12000);
    text(input.requestId, '请求标识', 160);
    return this.store.once(`library:${input.requestId}`, JSON.stringify({ botId, title, content }), () => {
      if (this.store.listWhere<LibraryNote>('bot-library', { botId }).length >= LIBRARY_MAX_NOTES) {
        throw new AppError(LIBRARY_FULL_MESSAGE);
      }
      const note: LibraryNote = {
        id: randomUUID(),
        botId,
        title,
        content,
        revision: 1,
        createdAt: new Date().toISOString(),
      };
      this.store.put('bot-library', note.id, note);
      return note;
    });
  }
  enableConnectorTriggers(connectors: ConnectorService) {
    this.wake.at(Date.now() + RECHECK_MS);
    this.issueWatches = new IssueWatchService(this.store, this.tasks, connectors);
    this.mailTriggers = new MailTriggerService(
      this.store,
      this.tasks,
      connectors,
      now => this.liveBudgetSpent(now),
      this.hooks,
      this.modelAvailability,
    );
  }
  tick(now = Date.now()) {
    this.lastTickAt = new Date();
    this.wake.reset();
    this.latestRuns.clear();
    const checks: Promise<void>[] = [];
    const routines = this.store.list<BotRoutine>('bot-routine');
    let next = this.mailTriggers?.tick(routines, now) ?? Infinity;
    for (const listed of routines) {
      if (listed.deleted || listed.paused) continue;
      const stored = this.clearStaleSkip(listed);
      if (stored.lastTaskId) this.latestRuns.add(stored.lastTaskId);
      const due = Date.parse(stored.nextRunAt ?? '');
      if (!stored.trigger && due > now) next = Math.min(next, due);
      const end = stored.until ? untilEnds(stored.until) : Infinity;
      if (end > now) next = Math.min(next, end);
      // A run that fell due on the last day still gets its catch-up run; only a run due after the end date is dropped.
      const runsAfterEnd = !stored.nextRunAt || due >= end;
      if (stored.until && now >= end && runsAfterEnd) {
        this.pauseWith(stored, routineEnded(stored.until));
        continue;
      }
      // Checked on every tick, not only when a run falls due, so a daily plan stops right after its third failure. The
      // scan runs once per latest run and revision, only when that run failed, and only for an active assistant's plan.
      if (this.lastRunFailed(stored)
        && this.store.get<BotDefinition>('bot', stored.botId)?.status === 'active'
        && this.failureUnchecked(stored) && this.failedInARow(this.normalized(stored))) {
        this.pauseWith(stored, KEEPS_FAILING);
        continue;
      }
      // A mail plan runs on mail only, even if an older host left it a nextRunAt (see BotRoutine.trigger). It still
      // stops when its skill is gone; the revision this bumps makes a check already reading its folder admit nothing.
      if (stored.trigger) {
        if (stored.skillId && !skillActive(this.store, stored.skillId)) {
          this.pauseWith(stored, SKILL_GONE);
        }
        continue;
      }
      if (!Number.isFinite(due) || due > now || this.bots.get(stored.botId).status !== 'active') continue;
      // A run that cannot follow its skill would quietly do something else, so the plan stops and says why.
      if (stored.skillId && !skillActive(this.store, stored.skillId)) {
        this.pauseWith(stored, SKILL_GONE);
        continue;
      }
      const routine = this.normalized(stored);
      if (this.lastRunBusy(stored)) {
        this.advanceOccurrence(routine, now, PREVIOUS_STILL_RUNNING);
        continue;
      }
      // A blocked occurrence stays due. Recheck budget at Shanghai midnight, or sooner on settings changes.
      // Some model availability changes and connector slot releases don't write product events.
      if (routine.lastError && routine.lastError === this.waitReason(now)) {
        const retry = routine.lastError === BUDGET_WAIT ? Date.parse(shanghaiDayWindow(now).end) : now + RECHECK_MS;
        next = Math.min(next, retry);
        continue;
      }
      if (!routine.issueWatch) {
        this.runDue(routine, now);
        continue;
      }
      const watcher = this.issueWatches;
      // During startup, wait for connector recovery before deciding whether the saved grant is still valid.
      if (!watcher?.available(routine.id)) {
        next = Math.min(next, now + RECHECK_MS);
        continue;
      }
      checks.push(watcher.check(routine, (latest, check) => {
        if (latest.skillId && !skillActive(this.store, latest.skillId)) return this.pauseWith(latest, SKILL_GONE);
        this.runDue(latest, Math.max(now, Date.now()), check);
      }).catch(error => {
        const latest = watcher.current(routine);
        if (!latest) return;
        if (error instanceof AppError && error.statusCode === 503) {
          this.advanceOccurrence(latest, Math.max(now, Date.now()), ISSUE_RETRY);
        } else if (error instanceof IssueAccessError || (error instanceof AppError && error.message === APP_SOURCE_CHANGED)) {
          this.store.transaction(() => {
            blockIssue(this.store, latest.id);
            this.pauseWith(latest, error.message);
          });
        } else {
          this.pauseWith(latest, error instanceof AppError ? error.message : '无法核对 Gitee Issue，请检查连接后恢复。');
        }
      }));
    }
    this.wake.at(next);
    if (checks.length) return Promise.all(checks);
  }

  private waitReason(now: number) {
    if (this.liveBudgetSpent(now)) return BUDGET_WAIT;
    const availability = this.modelAvailability?.();
    if (availability && !availability.canRun) return modelAdmissionError(availability).message;
  }

  private runDue(routine: BotRoutine, now: number, check?: IssueCheck) {
    if (check && check.state === check.baseline) {
      this.store.transaction(() => {
        recordIssueCheck(this.store, routine.id, check);
        this.advanceOccurrence(routine, now);
      });
      return;
    }
    // Keep the original occurrence due: restored budget admits one coalesced run.
    const wait = (reason: string) => {
      if (routine.lastError === reason && !check) return;
      this.store.transaction(() => {
        if (check) recordIssueCheck(this.store, routine.id, check);
        this.store.put('bot-routine', routine.id, { ...routine, lastError: reason });
      });
    };
    const blocked = this.waitReason(now);
    if (blocked) return wait(blocked);
    try {
      const advance = (task: TaskRecord) => {
        const current = this.routine(routine.botId, routine.id);
        if (current.revision !== routine.revision || current.paused || current.nextRunAt !== routine.nextRunAt) return;
        if (check) recordIssueCheck(this.store, routine.id, check, task.taskId);
        this.advanceOccurrence({ ...current, lastTaskId: task.taskId }, now);
      };
      const routineExecution = {
        routineId: routine.id, routineName: routine.name, scheduledAt: routine.nextRunAt!, revision: routine.revision,
        ...(routine.notifyOnlyOnChange ? { onlyChanges: true } : {}), ...(routine.skillId ? { skillId: routine.skillId } : {}),
        ...(check ? { issueChange: { number: routine.issueWatch!.number, from: check.baseline, to: check.state } } : {}),
        ...promptVersion(routine),
      };
      // Revision scopes the occurrence so updates/pause-resume cannot reuse a stale admission.
      const task = this.tasks.send(routine.botId, routine.prompt, `routine:${routine.id}:v${routine.revision}:${routine.nextRunAt}`, {
        guard: () => {
          const latest = this.routine(routine.botId, routine.id);
          const stale = latest.revision !== routine.revision || latest.paused || latest.nextRunAt !== routine.nextRunAt;
          if (stale || this.bots.get(routine.botId).status !== 'active') throw new AppError('计划已变更，忽略过期执行', 409);
        },
        origin: 'routine', routineExecution, onAdmitted: advance,
      });
      // Older hosts could crash between admission and cursor advancement. Repair from the original once result.
      const current = this.routine(routine.botId, routine.id);
      if (current.revision === routine.revision && !current.paused && current.nextRunAt === routine.nextRunAt) {
        this.store.transaction(() => {
          if (!this.tasks.get(task.taskId).routineExecution) this.tasks.patch(task.taskId, { routineExecution });
          advance(task);
        });
      }
      this.hooks.afterRoutineAdmission?.(task.taskId);
    } catch (error) {
      const current = this.store.get<BotRoutine>('bot-routine', routine.id);
      if (!current || current.deleted || this.bots.get(routine.botId).status !== 'active'
        || (current.revision ?? 1) !== routine.revision || current.nextRunAt !== routine.nextRunAt) return;
      if (error instanceof ModelAdmissionError) return wait(error.message);
      this.pauseWith(current, error instanceof AppError ? error.message : '计划无法提交，请检查后恢复');
    }
  }
  close() {
    this.unsubscribe();
    this.wake.close();
  }
}
