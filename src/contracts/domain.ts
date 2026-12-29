import type { DigestItem } from './digest.js';
import type { MemoryLayer } from './memory.js';
import type { AppSource, AppSourceReceipt } from './app-source.js';
import type { IssueChange } from './issue-watch.js';
import type { PageReference } from './pages.js';
import type { GoalAssignment, GoalSnapshot } from './goals.js';
import type { SkillSnapshotItem } from './skills.js';
import type { RoutineSchedule } from '../routines/schedule.js';
import type { MailTrigger } from '../routines/mail-trigger.js';
import type { FallbackReason } from '../models/routing/failures.js';
import type { ModelRoute, Tier } from '../models/routing/policy.js';
import type { UserAnswers } from './questions.js';
import type { GroupMemberSnapshot, GroupTranscriptEntry } from './group-chat.js';
export type BotStatus = 'active' | 'archiving' | 'archived';
export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
/** The task a Bot is on now: its oldest running task, else its oldest queued one. */
export interface CurrentTask {
  taskId: string;
  status: 'queued' | 'running';
  prompt: string;
  createdAt: string;
  /** Label of the step still running, else of the last one that finished; absent before the first tool call. */
  step?: string;
}
/** Per-Bot work state for the rail and header: queued or running tasks, the one it is on, and whether the latest failed. */
export interface BotActivity { running: number; lastFailed: boolean; current?: CurrentTask }
/** Outcome of the most recent real (non-simulated) model run, read from the request ledger. */
export interface LiveOutcome { state: 'ok' | 'pending' | 'failed'; at: string; reason?: string }
export interface ModelSelection { mode: 'simulation' | 'chatgpt'; providerId: string; modelId: string }
export interface BotDefinition {
  botId: string; ownerId: string; name: string; purpose: string; profileVersion: number;
  status: BotStatus; pinned: boolean; hidden: boolean; isMain: boolean; templateId?: string;
  color: string; createdAt: string; updatedAt: string;
}
export interface ChatMessage {
  id: string; seq?: number; botId: string; role: 'user' | 'assistant' | 'system'; content: string;
  taskId?: string; createdAt: string;
  /** Set once the user recalls the message; its text is no longer returned or sent to a model. */
  recalledAt?: string;
  /** The user's one emoji reaction (表情回应); shown under the message, never handed to a model. */
  reaction?: string;
}
/** The message a request replies to (回复), frozen at admission; its text leaves with the recalled message. */
export interface MessageQuote {
  messageId: string; role: 'user' | 'assistant'; content: string; truncated?: true; recalledAt?: string;
  /** Selected digest item, frozen from the source assistant message's task. Absent for ordinary quotes. */
  digestItemIndex?: number;
}
export type RoutineMaterials = 'snapshot' | 'latest';
/** Which result a plan repeats and whether it reads the material frozen with it or the Bot's current library. */
export interface RoutineSource { taskId: string; materials: RoutineMaterials; title: string }
export type DelegationReceipt = { childTaskId: string; botId: string; botName: string };
/** Appended to a hand-off result that stopped at the output cap, so the assistant reading it knows the text ends early. */
export const TRUNCATED_RESULT_NOTE = '（此结果在输出上限处被截断）';

export interface TaskRecord {
  taskId: string; runId: string; botId: string; revision: number; prompt: string;
  botSnapshot: BotDefinition; history: { role: string; content: string }[];
  /** Local-only provenance, parallel to history, so a correction can remove a later recall without adding new context. */
  historyIds?: string[];
  status: TaskStatus; response?: string; error?: string; conversationId?: string;
  phase: string; maxRequests: number; delayMs: number; createdAt: string; updatedAt: string;
  cancellationPending?: boolean;
  /** A user correction is a fresh read-only run. The two records share no runtime or output. */
  steerFrom?: string;
  supersededBy?: string;
  waitingForStop?: boolean;
  /** Set before the first non-read tool is handed control, including writes not yet reflected in the timeline. */
  actionStarted?: boolean;
  /** A document selected in this conversation, frozen at admission; opening it alone grants no modification. */
  pageReference?: PageReference;
  /** Infrastructure repair only; a model failure remains terminal. Missing on tasks admitted by older versions. */
  recoveryRetry?: { attempt: number; nextAttemptAt: string; stage: 'runtime' | 'projection' };
  /** The user recalled the chat message this task answers. */
  messageRecalledAt?: string;
  /** 回复: the quoted message this request was said to; context for this request only, never for a subtask. */
  quote?: MessageQuote;
  createdBotId?: string;
  model?: ModelSelection;
  modelRoute?: ModelRoute;
  modelUsage?: {
    providerId: string;
    modelId: string;
    tier: Tier;
    crossTier: boolean;
    fallbacks: { providerId: string; modelId: string; reason: FallbackReason }[];
  };
  libraryContext?: {
    id: string; title: string; content: string; revision?: number; fileName?: string; truncated?: boolean;
    /** Given with this message only; never part of the Bot's Library. */
    attachment?: boolean;
    /** Chat listings leave the text out (content is empty); GET /api/tasks/:id has it. */
    omitted?: true;
  }[];
  origin?: 'chat' | 'routine' | 'reply' | 'delegation' | 'summary' | 'group';
  parentTaskId?: string;
  /** A group message (origin 'group') and each member's reply to it (origin 'delegation') carry the group. */
  groupId?: string;
  /** The group's revision when the message was sent. */
  groupRevision?: number;
  /** A group message posted by confirming the host's hand-off card: that card, not words the user typed. */
  groupCardId?: string;
  /** The members @-mentioned, in order: the only authorization a group message gives for a handoff. */
  groupMentions?: string[];
  /**
   * 继续修改 in a group: the result (deliverable id) this message reworks, the member who made it, and that version's
   * request and reply as they were at admission.
   */
  groupReworks?: {
    deliverableId: string; botId: string; source: { taskId: string; prompt: string; response: string; createdAt: string };
  };
  /** The group's members as the message saw them. */
  groupMembers?: GroupMemberSnapshot[];
  /** The group's latest messages before this one, frozen at admission and copied to every member. */
  groupTranscript?: GroupTranscriptEntry[];
  delegationContext?: { botId: string; name: string; purpose: string; profileVersion: number }[];
  /** Assistants this request was handed to, in the order they ran (G10 B1). */
  delegations?: DelegationReceipt[];
  /** Everyone the request names, in order, recorded when the first is handed the work; the rest wait their turn. */
  plannedDelegations?: { botId: string; botName: string }[];
  /** The first receipt, as versions before G10 B1 read it; this version reads delegations through taskDelegations(). */
  delegationResult?: DelegationReceipt;
  /** Hand-offs refused at admission (a member archived or changed since), with the reason the user is shown. */
  delegationRefusals?: { botId: string; reason: string }[];
  /** For a handoff: what the assistants before it in the same request returned, frozen at admission. */
  priorDelegations?: { botName: string; status: TaskRecord['status']; response?: string; truncated?: true }[];
  /**
   * For a handoff: what the user's message carried after its handoff sentences (a memo, a list), the same for every
   * assistant it names and frozen at admission (#66). It is data for the assistant, never an instruction.
   */
  sharedMaterial?: { content: string; truncated?: true };
  /** Host-only comparison key for 运行一次. An automatic run carries its Issue number in issueChange. */
  manualIssueNumber?: string;
  routineExecution?: {
    routineId: string; routineName: string; scheduledAt: string; revision: number;
    /** The plan reminds only when the result changed (R2-06 monitoring). */
    onlyChanges?: boolean;
    /** Explicit user choice when this run started, independent of later plan edits. */
    saveResults?: true;
    /** The skill the plan follows; its frozen copy is in skillSnapshot. */
    skillId?: string;
    /** 运行一次: the user ran it now; the schedule did not move. */
    manual?: true;
    /** New mail in this folder started the run (R2-19); `count` mails, all in mailSnapshot or counted there. */
    mail?: { mailbox: string; count: number };
    /** Only the verified transition that started this run, never the Issue body. */
    issueChange?: IssueChange;
    /** When the plan's instructions were last set, as of admission; the 动态 card says 按 10/24 的偏好生成. */
    promptUpdatedAt?: string;
  };
  /**
   * The new mail that started a plan run, frozen at admission. Other people wrote it: it is data for the plan's own
   * prompt, never an instruction. `omitted` matched but were not copied; `unscanned` arrived but wait for the next check.
   */
  mailSnapshot?: {
    mailbox: string;
    mails: { from: string; to: string; cc?: string; subject: string; date: string; body: string; truncated: boolean }[];
    omitted: number;
    unscanned: number;
  };
  /** Skills enabled for the assistant, frozen at admission (R2-05); the model reads a body through use_skill. */
  skillSnapshot?: SkillSnapshotItem[];
  /** A watching plan's previous result, frozen at admission so the run compares against it, not whatever chat survives. */
  previousRun?: { taskId: string; response: string; digest?: { title: string; url: string }[] };
  /** A plan made from a result runs on that result; frozen at admission so later chat cannot change it. */
  sourceContext?: { taskId: string; prompt: string; response: string; createdAt: string; materials: RoutineMaterials };
  /** The result (deliverable id) this message continues from. */
  revisionOf?: string;
  /** 重新发送: the message (task id) this one repeats; recalling the request behind it takes this along. */
  resendOf?: string;
  /** Sent by a confirmed hand-off card: the words are the main assistant's, not the user's. */
  fromCard?: true;
  /** 动态 (R7-02 C, branch): the items this run published with publish_digest, shown as a card under its reply. */
  digest?: DigestItem[];
  /** Hash of the first normalized model request, before evidence-derived verification. Older records omit it. */
  digestRequestFingerprint?: string;
  /** Exact work ownership frozen at admission; older tasks without it have unknown ownership. */
  goalAssignment?: GoalAssignment;
  /** The assistant's open goals when the task was admitted (R7-01); absent when it has none. */
  goalContext?: GoalSnapshot[];
  /** Open goals left out of goalContext by its limits; absent when none were. */
  goalsOmitted?: number;
  /**
   * The Bot's confirmed memories as they were when the task was admitted; shared ones (every assistant's) come first
   * and say so.
   */
  memoryContext?: { id: string; content: string; revision: number; when?: string; shared?: true; layer?: MemoryLayer }[];
  /** Answers to the bot's question card; data for the model, never the request the guard binds to. */
  userAnswers?: UserAnswers;
  /** The question card this task asked; once set, the task takes no further action (see WAITING_FOR_ANSWER). */
  questionId?: string;
  recoveredAt?: string;
  /** The simulated request this read-only real answer repeats; recalling it takes this answer along. */
  simulationRetryOf?: string;
  /** One durable real re-answer per simulated request, shared by repeated connection callbacks. */
  simulationRetryTaskId?: string;
  replyRetryOf?: string;
  replyRetryTaskId?: string;
  replyStatus?: 'retrying' | 'succeeded' | 'failed';
  modelFailure?: { kind: 'network' | 'budget' | 'timeout' | 'provider' | 'interrupted'; code?: string; stage?: string };
  /** The reply stopped at the request's output cap (Pi stop reason `length`): the text ends early. Absent means whole. */
  responseTruncated?: true;
  /** A mail plan (R2-19) carries its trigger and `when` (等邮件：…) instead of a schedule. */
  routineContext?: {
    id: string; name: string; prompt: string; revision: number; schedule?: RoutineSchedule; trigger?: MailTrigger; when?: string;
    paused: boolean;
  }[];
  routineResult?: { action: string; routineId?: string; summary: string };
  proposalIds?: string[];
  /** `contentHash` is absent on snapshots frozen before R1-13; those never fall back to the current note. */
  librarySnapshot?: { noteId: string; revision: number; title: string; length: number; contentHash?: string }[];
  capabilities?: { web: boolean };
  /** The user chose a single read-only connector source. Ordinary chats retain their usual grants. */
  appSource?: AppSource;
  appSourceReceipt?: AppSourceReceipt;
  /** Connector repositories this task may read or propose writes to, frozen at admission. */
  connectorGrants?: { connectorId: string; resources: string[]; principalKey?: string; connectionRevision?: number }[];
  summarySnapshot?: {
    version: number;
    content: string;
    throughSeq: number;
  };
}
export interface BotSummary {
  botId: string;
  version: number;
  throughSeq: number;
  /** Continuation of one large message. throughSeq only covers complete messages. */
  partial?: { seq: number; offset: number };
  content: string;
  sourceTaskId: string;
  createdAt: string;
}
export interface BotCapabilities {
  botId: string;
  web: boolean;
  revision: number;
  updatedAt: string;
}
/** What was extracted from an uploaded document; `characters` is the full count even when the text was cut. */
export interface LibraryDocument { kind: 'pdf' | 'docx'; pages?: number; characters: number; truncated: boolean; bytes: number }
/** A file given with one message; consumed at admission or swept when it was never sent. */
export interface BotAttachment {
  id: string; botId: string; title: string; content: string; fileName: string; createdAt: string; document?: LibraryDocument;
  /** Given in this group (its host is `botId`): only that group's next message may carry it. */
  groupId?: string;
}
/** One confirmed memory of a Bot. Edits bump the revision; tasks freeze what they saw. */
export interface BotMemory {
  /** Legacy memories are standing preferences. Dates are inclusive Shanghai calendar days. */
  layer?: MemoryLayer;
  id: string; botId: string; content: string; revision: number; createdAt: string; updatedAt: string; sourceTaskId?: string;
  /** When the memory applies ("写周报时"); absent means always. */
  when?: string;
}
/** A memory every assistant uses (R4-01): written only by the user, in Settings → 记忆. */
export type SharedMemory = Omit<BotMemory, 'botId' | 'sourceTaskId'>;
export interface LibraryRevisionRecord {
  noteId: string;
  botId: string;
  revision: number;
  title: string;
  content: string;
  fileName?: string;
  createdAt: string;
}
export interface ActionProposal {
  proposalId: string;
  runId: string;
  taskId: string;
  botId: string;
  tool:
    | 'create_bot' | 'manage_routine' | 'delegate_to_bot' | 'remember' | 'connector_write' | 'library_write' | 'create_skill'
    | 'update_profile' | 'create_goal';
  args: Record<string, unknown>;
  instruction: string;
  summary: string;
  status: 'pending' | 'confirmed' | 'dismissed' | 'expired' | 'failed';
  result?: { summary: string; botId?: string; routineId?: string; taskId?: string; url?: string };
  /** For connector_write: the external action created when the card was confirmed. */
  actionId?: string;
  /** For connector_write: the text the model drafted and the text sent after the user changed it on the card. */
  edit?: { draftText: string; finalText: string };
  error?: string;
  createdAt: string;
  updatedAt: string;
}
type SettledStatus = Exclude<ActionProposal['status'], 'pending'>;
const SETTLED_WORDS: Record<SettledStatus, string> = {
  confirmed: '已确认', dismissed: '已取消', expired: '已失效', failed: '已失败',
};
/** Why a card that is no longer waiting cannot be confirmed or dismissed, in the words the card shows. */
export function settledCardMessage(status: SettledStatus, action: '确认' | '取消'): string {
  return `这张卡${SETTLED_WORDS[status]}，不能再${action}`;
}
export interface CreateBotInput { name?: string; purpose?: string; templateId?: string }
/** An assistant's name and role text, wherever they are written: the form, the API and a role change card (R4-06). */
export const BOT_NAME_MAX = 60;
export const BOT_PURPOSE_MAX = 2000;
/** The one line a role change card gives as its reason. */
export const PROFILE_REASON_MAX = 200;
/** A plan's name and what it asks for each run, wherever a plan is written: the form, the plan tool and the API. */
export const PLAN_NAME_MAX = 60;
export const PLAN_PROMPT_MAX = 8000;
/** How many of a chat's latest messages GET /api/bots/:id/chat returns by default, and at most. */
export const CHAT_PAGE = 200;
export const CHAT_PAGE_MAX = 1000;
/** The longest message the user sends to an assistant or a group. */
export const MESSAGE_MAX = 8000;
export const CORRECTION_SEPARATOR = '\n\n【本次调整】\n';
/** The longest part of a request one assistant is handed; a confirmed hand-off card sends it as one message. */
export const HANDOFF_OBJECTIVE_MAX = MESSAGE_MAX;
/** The most of the user's material, in characters, one handed-off assistant gets; the rest is cut and marked. */
export const HANDOFF_MATERIAL_MAX = 6000;
/** A connector the user disconnected whose secret a start could not delete: settings say so and its use is refused. */
export const DISCONNECT_PENDING = '断开未完成，请重试断开';
export const WECOM_CLI_SETUP_REQUIRED = 'WECOM_CLI_SETUP_REQUIRED';

/** Records saved before G10 B1 hold one receipt in delegationResult; newer ones hold the list. */
export function taskDelegations(task: Pick<TaskRecord, 'delegations' | 'delegationResult'>): DelegationReceipt[] {
  return task.delegations ?? (task.delegationResult ? [task.delegationResult] : []);
}

export class AppError extends Error {
  constructor(message: string, public statusCode = 400, public code?: string) {
    super(message);
  }
}
export function text(value: unknown, field: string, max: number, required = true): string {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string') throw new AppError(`${field}必须是文本`);
  const result = value.trim();
  if ((required && !result) || result.length > max) throw new AppError(`${field}为空或超过 ${max} 字`);
  return result;
}

export function isLiveTask(task: TaskRecord): boolean {
  return (task.modelRoute?.candidates.length ?? 0) > 0 || task.model?.mode === 'chatgpt';
}

/** Only a user's own, still read-only chat may be redirected. The host also checks durable receipts. */
export function canSteer(task: TaskRecord): boolean {
  return (task.origin ?? 'chat') === 'chat' && (task.status === 'running' || task.status === 'queued')
    && !task.groupId && !task.parentTaskId && !task.fromCard && !task.messageRecalledAt && !task.cancellationPending
    && !task.simulationRetryOf && !task.replyRetryOf && !task.userAnswers && !task.resendOf && !task.questionId
    && !task.revisionOf && !task.pageReference && !task.routineExecution && !task.actionStarted && !task.supersededBy
    && !task.waitingForStop && !task.createdBotId && !task.routineResult && !task.proposalIds?.length
    && task.prompt.length + CORRECTION_SEPARATOR.length < MESSAGE_MAX
    && !task.digest && !taskDelegations(task).length;
}

export function canRetrySimulation(task: TaskRecord): boolean {
  return task.status === 'succeeded' && !task.steerFrom && !isLiveTask(task) && (task.origin ?? 'chat') === 'chat'
    && !task.groupId && !task.parentTaskId && !task.fromCard && !task.messageRecalledAt
    && !task.createdBotId && !task.routineResult && !taskDelegations(task).length && !task.questionId;
}
