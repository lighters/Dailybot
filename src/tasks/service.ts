import { familyCalls } from '../runtime/budget.js';
import type { PageReferenceInput } from '../contracts/pages.js';
import { isAppSource, sameAppSource, type AppSource } from '../contracts/app-source.js';
import { PageService } from './pages.js';
import {
  digestMarkdown, withDigest,
  DIGEST_ITEMS_MAX, DIGEST_TEXT_MAX, DIGEST_TITLE_MAX, DIGEST_TOPIC_MAX, DIGEST_URL_MAX, oneLine, type DigestItem,
} from '../contracts/digest.js';
import { WEB_READING_DEFAULT } from '../bots/capabilities.js';
import { randomUUID } from 'node:crypto';
import {
  ATTACHMENT_MISSING, LIBRARY_CONTEXT_CHARACTERS, LIBRARY_CONTEXT_NOTES, LIBRARY_MAX_NOTES, LIBRARY_SELECTION_MESSAGE, selectContextNotes,
} from '../contracts/library-context.js';
import { ProductStore } from '../storage/product-store.js';
import { BotService } from '../bots/service.js';
import {
  AppError,
  text,
  type TaskRecord,
  type TaskStatus,
  type ModelSelection,
  isLiveTask,
  canRetrySimulation,
  canSteer,
  CORRECTION_SEPARATOR,
  MESSAGE_MAX,
  taskDelegations,
  type BotSummary,
  type BotAttachment,
  type BotMemory,
  type SharedMemory,
  type ChatMessage,
  type ActionProposal,
  type MessageQuote,
} from '../contracts/domain.js';
import { QUOTE_MAX_CHARACTERS, isReactionEmoji } from '../contracts/message-actions.js';
import {
  assertModelAdmissible,
  MODEL_NOT_CONNECTED_CODE,
  MODEL_UNAVAILABLE_MESSAGE,
  ModelAdmissionError,
  modelAdmissionError,
  type ModelAvailability,
} from '../contracts/model-availability.js';
import type { ModelRoute } from '../models/routing/policy.js';
import { readBudgetSettings } from '../models/budget-settings.js';
import { describePlan, isShanghaiDay, resolveRoutineSource, type BotRoutine } from '../bots/workspace.js';
import { untilEnds } from '../routines/schedule.js';
import { APP_SOURCE_OR_MAIL, inheritAppSource } from '../routines/app-source.js';
import { completeIssueReply, settleIssueCheck, watchedIssueNumber } from '../routines/issue-watch.js';
import { recordRoutineResult } from '../notifications/service.js';
import type { TaskStep } from '../contracts/events.js';
import { listTaskSteps } from './steps.js';
import { contentHash } from '../evidence/service.js';
import { frozenSkills } from '../skills/service.js';
import type { BotCapabilityService } from '../bots/capabilities.js';
import { type ConnectorService, frozenConnectorGrants } from '../connectors/framework/service.js';
import { SUMMARY_CHARACTERS, settleSummary, invalidateSummary, type SummaryService } from '../bots/summary.js';
import type { DeliverableService } from './deliverables.js';
import type { ProposalService } from './proposals.js';
import { GOAL_KIND, frozenGoals, type Goal } from '../contracts/goals.js';
import {
  MEMORY_MAX_CHARACTERS, SHARED_MEMORY_KIND, currentMemory, frozenMemories, memoryIntent, sharedMemoryIntent,
} from '../contracts/memory.js';
import { QUESTION_KIND, type UserAnswers, type UserQuestion } from '../contracts/questions.js';
import {
  GROUP_STATUS_PREFIX, NO_CLOSING_MARK, conversationOf, groupConversationId, type GroupMemberSnapshot, type GroupTranscriptEntry,
} from '../contracts/group-chat.js';

const CONVERSATION_HITS = 8;
const SNIPPET_BEFORE = 60;
const SNIPPET_AFTER = 140;
// How far back a watching plan looks for its last success when its last run did not finish.
const BASELINE_SCAN_TASKS = 200;
const DAY_MS = 86_400_000;
const NO_CONVERSATION_HIT = '这个助手以前的聊天里没有找到相关内容；请如实告诉用户没有记录，不要猜测。';
const CONVERSATION_SEARCH_CHAT_ONLY = '只能在用户的聊天里检索以前的聊天';
export const CONVERSATION_QUERY_MAX = 200;
interface ConversationSearch { query: string; from?: string; to?: string }
/** `source`: the "user" text was a plan's prompt or a hand-off, not something the user typed then. */
interface ConversationHit {
  messageId: string; role: 'user' | 'assistant'; createdAt: string; snippet: string; source?: 'routine' | 'delegation';
}
/** How much of one chat message a later request's history carries. */
const HISTORY_MESSAGE_CHARACTERS = 4000;
/** Same cut as a history message, so a watching run sees as much of its last result as the chat would show. */
const PREVIOUS_RUN_CHARACTERS = HISTORY_MESSAGE_CHARACTERS;
// No card summary here: it is model-written, and this line speaks for the user.
const EDITED_SEND_NOTE = '（用户在确认卡上修改了正文后确认发送；实际发出的是下面这段用户修改后的文字，以它为准）';

/** Everything a message may carry besides its text; the HTTP route passes only the material fields. */
export interface SendOptions {
  guard?: () => void;
  origin?: 'chat' | 'routine' | 'summary';
  routineExecution?: TaskRecord['routineExecution'];
  /** Version the user saw before pressing 现在运行一次. Earlier clients omit it. */
  expectedRoutineRevision?: number;
  onAdmitted?: (task: TaskRecord) => void;
  noteIds?: string[];
  appSource?: AppSource;
  attachmentIds?: string[];
  /** 继续修改: the result this message reworks; its text is handed over as sourceContext. */
  revisionOf?: string;
  /** A trusted Page locator; its body and authority are frozen atomically at admission. */
  pageReference?: PageReferenceInput;
  /** Answers to a question card: carried as data, shown in the chat as `display` instead of the repeated prompt. */
  answers?: { userAnswers: UserAnswers; display: string };
  /**
   * The task this one runs again (a question card's answer): its frozen material and quote are reused, because the
   * files given with that message were consumed when it was admitted, its chosen notes must not widen, and the quoted
   * message may have changed since.
   */
  rerunOf?: TaskRecord;
  /**
   * A confirmed hand-off card sent to another assistant's own chat: the files the user gave with the message that made
   * the card go with it (frozen as they were), the host's own notes do not.
   */
  filesOf?: TaskRecord;
  /** The text is a confirmed hand-off card's objective, written by the model: a 记住 in it raises no memory card. */
  fromCard?: true;
  /**
   * A message posted for another one (a confirmed hand-off card in a group): it reads that message's frozen material,
   * whose files were consumed when it was admitted, but not its quote.
   */
  materialsOf?: TaskRecord;
  /** 重新发送 of a message that did not finish: the same request again, with that message's own inputs. */
  resendOf?: string;
  /** 回复: the message this one is said to; its text is frozen into the task as `quote`. */
  quoteMessageId?: string;
  /** The selected item of that message's digest; resolved from trusted storage at admission. */
  digestItemIndex?: number;
  /** A mail-triggered plan run: the new mail, frozen into the task as data. */
  mailSnapshot?: TaskRecord['mailSnapshot'];
  /** A message to a group its host answers: kept in the group's conversation, keyed by group and request. */
  group?: GroupSend;
}

/** What a group message freezes; `admit` runs inside the admission transaction, so its checks and reads are atomic. */
export interface GroupSend {
  groupId: string;
  mentions: string[];
  /** Posted by confirming this hand-off card. */
  cardId?: string;
  /** 继续修改 of a result said in this group (deliverable id); `admit` checks it and freezes its last version. */
  reworks?: string;
  admit: () => {
    revision: number; members: GroupMemberSnapshot[]; transcript: GroupTranscriptEntry[]; reworks?: TaskRecord['groupReworks'];
  };
}

const RECALLED_PROPOSAL = '已随撤回取消';

const DIGEST_ORIGINS: readonly string[] = ['chat', 'routine'];
const DIGEST_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const DIGEST_LINK = '来源链接只能是 http 或 https';

function digestUrl(value: string): string {
  const url = text(value, '来源链接', DIGEST_URL_MAX);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new AppError(DIGEST_LINK);
  }
  // A link carrying credentials would show them on the card.
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new AppError(DIGEST_LINK);
  // Stored as parsed (percent-encoded), so the card, the download and the comparison with what was read agree; encoding
  // can lengthen it, so the limit is checked again.
  return text(parsed.href, '来源链接', DIGEST_URL_MAX);
}

/** One page for comparing a source with what was read: no fragment, no trailing slash; URL already folds the host. */
function samePage(value: string): string {
  try {
    const url = new URL(value);
    url.hash = '';
    url.pathname = url.pathname.replace(/\/+$/u, '') || '/';
    return url.href;
  } catch {
    return value;
  }
}

/** Normalize model input before deriving verification from the run's evidence. */
function digestItem(item: DigestItem): DigestItem {
  const date = item.source.date;
  if (date !== undefined && !DIGEST_DATE.test(date)) throw new AppError('来源日期应写成 YYYY-MM-DD');
  const url = digestUrl(item.source.url);
  return {
    topic: oneLine(text(item.topic, '主题', DIGEST_TOPIC_MAX)),
    title: oneLine(text(item.title, '标题', DIGEST_TITLE_MAX)),
    body: text(item.body, '内容', DIGEST_TEXT_MAX),
    why: text(item.why, '与你有关', DIGEST_TEXT_MAX),
    source: {
      url, firsthand: item.source.firsthand === true,
      verified: item.source.verified === true,
      ...(date ? { date } : {}),
    },
  };
}

export class TaskService {
  private connectorService?: ConnectorService;
  setConnectorService(service: ConnectorService) { this.connectorService = service; }
  /** Plan edits and new task admissions share the same grant, connection revision and pending-change checks. */
  freezeConnectorContext(botId: string, appSource?: AppSource) {
    const connectorGrants = frozenConnectorGrants(this.store, botId, appSource);
    return {
      ...(connectorGrants.length ? { connectorGrants } : {}),
      ...(appSource ? { appSource, appSourceReceipt: this.connectorService?.sourceReceipt(botId, appSource) } : {}),
    };
  }
  private pageService?: PageService;
  setPageService(pages: PageService): void { this.pageService = pages; }
  private summaryService?: SummaryService;
  private deliverableService?: DeliverableService;
  setDeliverableService(service: DeliverableService) { this.deliverableService = service; }
  private proposalService?: ProposalService;
  setProposalService(service: ProposalService) { this.proposalService = service; }

  constructor(
    private store: ProductStore,
    private bots: BotService,
    private maxRequests: number | undefined,
    private delayMs: number,
    private selectModel?: () => ModelSelection,
    private capabilities?: BotCapabilityService,
    private routeModel?: (task: TaskRecord) => ModelRoute | undefined,
    private modelAvailability?: () => ModelAvailability
  ) {}

  // A routed task never carries the legacy selection; unrouted tasks keep today's recorded model.
  freezeModel(task: TaskRecord): void {
    const route = this.routeModel?.(task);
    if (route) {
      task.modelRoute = route;
      return;
    }
    const legacy = this.selectModel?.();
    if (legacy) task.model = legacy;
  }

  freezeHandoffModel(child: TaskRecord, parent: TaskRecord): void {
    if (!isLiveTask(parent)) {
      // Recovering a simulation must never turn its children into paid calls.
      child.model = structuredClone(parent.model ?? { mode: 'simulation', providerId: 'faux', modelId: 'faux-1' });
      return;
    }
    const availability = this.modelAvailability?.();
    if (availability) assertModelAdmissible(availability);
    const route = !availability || availability.mode === 'live' ? this.routeModel?.(child) : undefined;
    if (route?.candidates.length) {
      child.modelRoute = route;
      return;
    }
    // Standalone callers without a host policy can have only the parent's legacy direct model.
    if (!availability && parent.model?.mode === 'chatgpt') {
      child.model = structuredClone(parent.model);
      return;
    }
    throw modelAdmissionError({ mode: 'unavailable', canRun: false });
  }

  private assertAdmissible(task: TaskRecord): void {
    if (!this.modelAvailability) return;
    const availability = this.modelAvailability();
    assertModelAdmissible(availability);
    if (!isLiveTask(task) && availability.mode !== 'simulation') {
      throw modelAdmissionError({
        mode: 'unavailable',
        canRun: false,
        reason: MODEL_UNAVAILABLE_MESSAGE,
      });
    }
  }

  setSummaryService(summaries: SummaryService): void {
    this.summaryService = summaries;
  }

  send(botId: string, prompt: string, requestId: string, options: SendOptions = {}) {
    const resent = options.resendOf === undefined ? undefined : this.resendable(botId, options);
    const { guard, routineExecution, onAdmitted, quoteMessageId, digestItemIndex, group, mailSnapshot } = options;
    // A resent answer is still that answer: the same data, shown as the same 回答《…》 line, so the card is not asked again.
    const answers = options.answers ?? (resent?.userAnswers ? {
      userAnswers: resent.userAnswers,
      display: this.chat(botId).find(m => m.taskId === resent.taskId && m.role === 'user')?.content ?? resent.prompt,
    } : undefined);
    const revisionOf = options.revisionOf ?? resent?.revisionOf;
    const rerunOf = options.rerunOf ?? resent;
    const origin = group ? 'group' : options.origin ?? 'chat';
    if (options.appSource !== undefined && (origin !== 'chat' || rerunOf || !isAppSource(options.appSource))) {
      throw new AppError('请在单聊中重新选择本次使用的应用资料');
    }
    const requestedApp = rerunOf?.appSource ?? options.appSource;
    if (revisionOf !== undefined) text(revisionOf, '成果引用', 160);
    if (quoteMessageId !== undefined) text(quoteMessageId, '引用的消息', 160);
    if (digestItemIndex !== undefined && (!quoteMessageId || !Number.isInteger(digestItemIndex)
      || digestItemIndex < 0 || digestItemIndex >= DIGEST_ITEMS_MAX)) {
      throw new AppError('动态条目索引无效，需要引用所属消息');
    }
    const maxPromptLength = origin === 'summary' ? SUMMARY_CHARACTERS : MESSAGE_MAX;
    prompt = text(prompt, '消息', maxPromptLength);
    if (resent && prompt !== resent.prompt) throw new AppError('重新发送的内容要与原消息相同');
    text(requestId, '请求标识', 160);
    const noteIds = options.noteIds;
    const attachmentIds = options.attachmentIds;
    for (const ids of [noteIds, attachmentIds]) {
      const malformed = ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || id.length > 160));
      if (malformed) throw new AppError('资料选择无效');
    }
    if (noteIds && new Set(noteIds).size > LIBRARY_CONTEXT_NOTES) throw new AppError(LIBRARY_SELECTION_MESSAGE);
    const bot = this.bots.get(botId);
    // A retry of a versioned manual run still refers to that version, even after the saved prompt changed.
    const requestedRun = routineExecution?.manual && options.expectedRoutineRevision !== undefined
      ? { routineId: routineExecution.routineId, expectedRevision: options.expectedRoutineRevision } : { prompt };
    const signature = {
      botId, ...requestedRun, ...(noteIds ? { noteIds } : {}), ...(attachmentIds?.length ? { attachmentIds } : {}),
      ...(requestedApp ? { appSource: requestedApp } : {}),
      ...(revisionOf ? { revisionOf } : {}),
      ...(options.pageReference ? { pageReference: options.pageReference } : {}),
      ...(answers ? { answers: answers.userAnswers } : {}),
      ...(quoteMessageId ? { quoteMessageId } : {}),
      ...(digestItemIndex !== undefined ? { digestItemIndex } : {}),
      ...(resent ? { resendOf: resent.taskId } : {}),
      ...(group ? {
        groupId: group.groupId, mentions: group.mentions, ...(group.cardId ? { cardId: group.cardId } : {}),
        ...(group.reworks ? { reworks: group.reworks } : {}),
      } : {}),
    };
    const conversation = group ? groupConversationId(group.groupId) : botId;
    const key = group ? `group-send:${group.groupId}:${requestId}` : `message:${requestId}`;
    const admitted = this.store.once(key, JSON.stringify(signature), () => {
      guard?.();
      if (bot.status !== 'active') throw new AppError('Bot 已归档或正在归档', 409);
      const availability = this.modelAvailability?.();
      if (availability) assertModelAdmissible(availability);
      const frozenGroup = group?.admit();
      if (options.pageReference && rerunOf) throw new AppError('重答沿用原消息的文档引用，不能另带');
      if (options.pageReference && (revisionOf || group?.reworks)) {
        throw new AppError('文档引用不能与旧成果修改引用同时使用');
      }
      if (options.pageReference && !this.pageService) throw new AppError('文档服务尚不可用', 503);
      const pageReference = rerunOf?.pageReference
        ? this.reusePageReference(rerunOf.pageReference)
        : options.pageReference
          ? this.pageService!.freeze(botId, options.pageReference, prompt, group?.groupId, group?.mentions)
          : undefined;
      const taskId = randomUUID();
      const now = new Date().toISOString();
      const quote = quoteMessageId ? this.frozenQuote(conversation, quoteMessageId, digestItemIndex) : rerunOf?.quote;
      // Freeze the user's choice once for scheduled, manual and mail runs, never by looking up the plan at completion.
      const plan = origin === 'routine' && routineExecution
        ? this.store.get<BotRoutine>('bot-routine', routineExecution.routineId)
        : undefined;
      const saveResults = plan?.saveResults === true && plan.botId === botId && plan.revision === routineExecution?.revision;
      // A plan made from a result repeats that result, so it never reads the chat or its summary.
      const routineSource = plan?.source;
      const sourceTask = routineSource ? resolveRoutineSource(this.store, botId, routineSource) : undefined;
      const revised = revisionOf ? this.get(this.resolveRevision(botId, revisionOf).taskId) : undefined;
      if (revised?.messageRecalledAt) throw new AppError('这条成果的请求已撤回，不能继续修改', 409);
      const revisionTask = revised ?? (pageReference?.action === 'revise' ? this.get(pageReference.taskId) : undefined);
      // Resolve on first admission only. A result, plan or saved Page can narrow a request, never widen it.
      const appSource = inheritAppSource(plan?.appSource ?? requestedApp, sourceTask?.appSource ?? revisionTask?.appSource);
      if (appSource && (mailSnapshot || plan?.trigger)) throw new AppError(APP_SOURCE_OR_MAIL, 409);
      if (appSource && (group || origin === 'summary')) throw new AppError('应用资料仅用于助手单聊和计划', 409);
      const connectorContext = group || origin === 'summary' ? {} : this.freezeConnectorContext(botId, appSource);
      // A summary never sees use_skill, so freezing skill text there would only enlarge the stored task.
      const skillSnapshot = origin === 'summary' ? [] : frozenSkills(this.store, botId, routineExecution?.skillId);
      const previousRun = routineExecution?.onlyChanges ? this.previousRun(routineExecution.routineId, appSource) : undefined;
      // A group message reads the group's own frozen record, and a repeated result its source, never the host chat.
      const readsChat = origin !== 'summary' && !sourceTask && !group && !(origin === 'routine' && appSource);
      const latestSummary = readsChat
        ? this.summaryService?.getLatest(botId) ?? this.store.get<BotSummary>('bot-summary-latest', botId)
        : undefined;
      const summarySnapshot = latestSummary
        ? {
            version: latestSummary.version,
            content: latestSummary.content,
            throughSeq: latestSummary.throughSeq,
          }
        : undefined;
      const filteredMessages = readsChat
        ? this.store.contextWindow(botId, summarySnapshot?.throughSeq ?? 0, summarySnapshot ? 10 : 20, 'latest')
        : [];
      const edits = readsChat ? this.editedSends(filteredMessages) : new Map<string, string[]>();
      const history = readsChat ? filteredMessages.flatMap(m => [
        { role: m.role, content: m.content.slice(0, HISTORY_MESSAGE_CHARACTERS) },
        ...(m.role === 'assistant' && m.taskId ? edits.get(m.taskId) ?? [] : []).map(content => ({ role: 'user', content })),
      ]) : [];
      const historyIds = filteredMessages.flatMap(m => [
        m.id, ...(m.role === 'assistant' && m.taskId ? edits.get(m.taskId) ?? [] : []).map(() => m.id),
      ]);
      // A group message carries only the files given with it: the host's own Library stays out of what members read.
      const allLibrary = group || origin === 'summary' ? [] : this.store
        .listWhere<{
          id: string;
          botId: string;
          title: string;
          content: string;
          revision?: number;
          fileName?: string;
        }>('bot-library', { botId });
      const frozen = sourceTask && routineSource?.materials === 'snapshot' ? sourceTask : rerunOf ?? options.materialsOf;
      // An explicit choice narrows both what the model reads and what its tools can search.
      const searchable = noteIds ? selectContextNotes(allLibrary, noteIds) : allLibrary.slice(-LIBRARY_MAX_NOTES);
      const librarySnapshot = frozen ? structuredClone(frozen.librarySnapshot ?? []) : searchable.map(n => ({
        noteId: n.id,
        revision: n.revision ?? 1,
        title: n.title,
        length: n.content.length,
        contentHash: contentHash(n.content),
      }));
      // Attachments are consumed here: the task's snapshot is their only remaining home.
      const attachments = [...new Set(attachmentIds ?? [])].map(id => {
        const record = this.store.get<BotAttachment>('bot-attachment', id);
        // A group's files go only with that group's messages; a chat's only with that chat's.
        const scoped = record && record.botId === botId && record.groupId === group?.groupId;
        if (!scoped) throw new AppError(ATTACHMENT_MISSING);
        return record;
      });
      if (frozen && attachments.length > 0) throw new AppError('按成果重做的计划不能附带本次文件');
      const given = (options.filesOf?.libraryContext ?? []).filter(note => note.attachment);
      const givenIds = new Set(given.map(note => note.id));
      const givenSnapshot = (options.filesOf?.librarySnapshot ?? []).filter(note => givenIds.has(note.noteId));
      const room = LIBRARY_CONTEXT_NOTES - attachments.length - given.length;
      const carried = noteIds ? searchable : selectContextNotes(allLibrary, undefined, room);
      if (carried.length + attachments.length + given.length > LIBRARY_CONTEXT_NOTES) throw new AppError(LIBRARY_SELECTION_MESSAGE);
      for (const attachment of attachments) this.store.remove('bot-attachment', attachment.id);
      const snapshotEntry = (n: { id: string; revision?: number; title: string; content: string }) => ({
        noteId: n.id, revision: n.revision ?? 1, title: n.title, length: n.content.length,
        contentHash: contentHash(n.content),
      });
      if (!frozen) librarySnapshot.push(...attachments.map(snapshotEntry), ...structuredClone(givenSnapshot));
      const contextEntry = (n: { id: string; title: string; content: string; revision?: number; fileName?: string }) => ({
        id: n.id,
        title: n.title,
        content: n.content.slice(0, LIBRARY_CONTEXT_CHARACTERS),
        revision: n.revision ?? 1,
        ...(n.fileName ? { fileName: n.fileName } : {}),
        truncated: n.content.length > LIBRARY_CONTEXT_CHARACTERS,
      });
      const libraryContext = frozen ? structuredClone(frozen.libraryContext ?? []) : [
        ...carried.map(contextEntry),
        ...attachments.map(a => ({ ...contextEntry(a), attachment: true })),
        ...structuredClone(given),
      ];
      // 继续修改 hands the previous version over like a bound plan does, but keeps the chat history: the user is
      // still in that conversation and may refer to it.
      const sourceContext = sourceTask && routineSource
        ? {
            taskId: sourceTask.taskId,
            prompt: sourceTask.messageRecalledAt ? '' : sourceTask.prompt,
            response: withDigest(sourceTask.response ?? '', sourceTask.digest),
            createdAt: sourceTask.createdAt,
            materials: routineSource.materials,
          }
        : revised
        ? {
            taskId: revised.taskId, prompt: revised.prompt,
            response: withDigest(revised.response ?? '', revised.digest), createdAt: revised.createdAt,
            materials: 'latest' as const,
          }
        : undefined;
      const delegationContext = frozenGroup
        ? frozenGroup.members.map(({ botId: id, name, purpose, profileVersion }) => ({ botId: id, name, purpose, profileVersion }))
        : bot.isMain && origin === 'chat'
          ? this.bots
              .list()
              .filter(b => b.ownerId === bot.ownerId && b.status === 'active' && b.botId !== botId)
              .map(b => ({ botId: b.botId, name: b.name, purpose: b.purpose, profileVersion: b.profileVersion }))
          : [];
      const routineContext: NonNullable<TaskRecord['routineContext']> = origin === 'summary' ? [] : this.store
        .listWhere<BotRoutine>('bot-routine', { botId })
        .filter(routine => !routine.deleted)
        .map(routine => ({
          id: routine.id,
          name: routine.name,
          prompt: routine.prompt,
          revision: routine.revision ?? 1,
          // A mail plan's one-time schedule is only what older hosts read (see BotRoutine.trigger), not when it runs.
          ...(routine.trigger
            ? { trigger: routine.trigger, when: describePlan(routine) }
            : { schedule: routine.schedule ?? { kind: 'interval', intervalMinutes: routine.intervalMinutes! } }),
          paused: routine.paused,
        }));
      const capabilities = { web: this.webEnabled(botId) };
      // Frozen like the material: a memory edited later must not change what an admitted task saw.
      const memoryContext = origin === 'summary'
        ? undefined
        : frozenMemories(this.store.list<SharedMemory>(SHARED_MEMORY_KIND), this.store.listWhere<BotMemory>('bot-memory', { botId }));
      // The assistant's open goals (R7-01), frozen like its memories; paused, done and ended ones are not handed to the
      // model, and only its own chat and plans work on them.
      const { goals: goalContext, omitted: goalsOmitted } = origin === 'chat' || origin === 'routine'
        ? frozenGoals(this.store.listWhere<Goal>(GOAL_KIND, { botId, status: ['active'] }))
        : { goals: [], omitted: 0 };
      // Retrying or explicitly revising repeats the original ownership, including an unknown legacy assignment.
      // Reusing a result as material for a new plan does not make that result's goal own the new work.
      const assignmentSource = rerunOf ?? revisionTask;
      const assignedGoal = !assignmentSource && origin === 'routine' && routineExecution
        ? this.store.listWhere<Goal>(GOAL_KIND, { botId, status: ['active'] })
          .find(goal => goal.routineIds?.includes(routineExecution.routineId))
        : undefined;
      const goalAssignment = assignmentSource
        ? assignmentSource.goalAssignment && structuredClone(assignmentSource.goalAssignment)
        : assignedGoal && { goalId: assignedGoal.goalId, revision: assignedGoal.revision };
      const task: TaskRecord = {
        taskId,
        runId: taskId,
        botId,
        prompt,
        revision: 1,
        botSnapshot: bot,
        history,
        ...(historyIds.length ? { historyIds } : {}),
        status: 'queued',
        phase: '等待执行',
        maxRequests:
          origin === 'summary'
            ? 1
            : (this.maxRequests ??
              readBudgetSettings(this.store).perTaskRequests),
        delayMs: this.delayMs,
        createdAt: now,
        updatedAt: now,
        libraryContext,
        librarySnapshot,
        capabilities,
        ...connectorContext,
        routineContext,
        delegationContext,
        origin,
        ...(summarySnapshot ? { summarySnapshot } : {}),
        ...(routineExecution ? { routineExecution: saveResults ? { ...routineExecution, saveResults: true } : routineExecution } : {}),
        ...(routineExecution?.manual && plan?.issueWatch ? { manualIssueNumber: plan.issueWatch.number } : {}),
        ...(sourceContext ? { sourceContext } : {}),
        ...(previousRun ? { previousRun } : {}),
        ...(mailSnapshot ? { mailSnapshot } : {}),
        ...(skillSnapshot.length ? { skillSnapshot } : {}),
        ...(revisionOf ? { revisionOf } : {}),
        ...(pageReference ? { pageReference } : {}),
        ...(resent ? { resendOf: resent.taskId } : {}),
        // A resend, or an answer re-running the request, repeats the card's words; they stay the main assistant's.
        ...(options.fromCard || rerunOf?.fromCard ? { fromCard: true } : {}),
        ...(memoryContext ? { memoryContext } : {}),
        ...(goalAssignment ? { goalAssignment } : {}),
        ...(goalContext.length ? { goalContext } : {}),
        ...(goalsOmitted ? { goalsOmitted } : {}),
        ...(answers ? { userAnswers: answers.userAnswers } : {}),
        ...(quote ? { quote } : {}),
        ...(group && frozenGroup ? {
          groupId: group.groupId, groupRevision: frozenGroup.revision, groupMentions: [...group.mentions],
          groupMembers: frozenGroup.members, groupTranscript: frozenGroup.transcript,
          ...(group.cardId ? { groupCardId: group.cardId } : {}),
          ...(frozenGroup.reworks ? { groupReworks: frozenGroup.reworks } : {}),
        } : {}),
      };
      this.freezeModel(task);
      this.assertAdmissible(task);
      this.store.put('task', taskId, task);
      if (origin !== 'summary') {
        this.store.message(conversation, 'user', answers?.display ?? prompt, taskId);
      }
      this.store.db.prepare('INSERT INTO outbox VALUES(?,?,?)').run(taskId, taskId, 'pending');
      onAdmitted?.(task);
      return task;
    });
    // An explicit 记住 becomes a proposal the user confirms; the model never writes memory on its own. The proposal
    // id derives from the task, so a replayed request finds the same proposal instead of a second one.
    // An answer or a resend repeats the original request, whose 记住 was already turned into a card the first time.
    // "所有助手都记住……" asks for a memory every assistant uses; confirming writes it to Settings → 记忆.
    const spoken = origin === 'chat' && !answers && !resent && !options.fromCard;
    const asked = spoken ? sharedMemoryIntent(prompt) : undefined;
    // Asking again for what every assistant keeps already, or is waiting on a card for, makes no second card.
    const sharedAsk = asked && !this.store.list<SharedMemory>(SHARED_MEMORY_KIND).some(m => m.content === asked && currentMemory(m))
      && !this.store.listWhere<ActionProposal>('action-proposal', { status: ['pending'] })
        .some(card => card.tool === 'remember' && card.args.scope === 'shared' && card.args.content === asked)
      ? asked : undefined;
    const remembered = sharedAsk ?? (spoken && !asked ? memoryIntent(prompt) : undefined);
    if (remembered && this.proposalService) {
      const cut = remembered.length > MEMORY_MAX_CHARACTERS;
      const content = cut ? remembered.slice(0, MEMORY_MAX_CHARACTERS) : remembered;
      this.proposalService.create({
        runId: admitted.taskId, taskId: admitted.taskId, botId, tool: 'remember', instruction: prompt,
        args: sharedAsk ? { content, scope: 'shared' } : { content },
        summary: `${sharedAsk ? '所有助手记住' : '记住'}：${content}${cut ? `（已截断至 ${MEMORY_MAX_CHARACTERS} 字）` : ''}`,
      });
    }
    // The replay cache holds the admission-time record; a recall since then has blanked the request and its quote.
    const current = this.get(admitted.taskId);
    // One resend per message: once that copy is recalled, replaying it would look like the button did nothing.
    if (resent && current.messageRecalledAt) {
      throw new AppError('上次重新发送的那条已撤回；要再发一次，请用“编辑后重发”', 409);
    }
    return current;
  }
  /** 重新发送 repeats one of this chat's own messages that stopped or failed; its inputs come with it, nothing else. */
  private resendable(botId: string, options: SendOptions): TaskRecord {
    const origin = this.store.get<TaskRecord>('task', text(options.resendOf, '要重新发送的消息', 160));
    // Only the user's own chat messages: a plan run, a hand-off child or a reply carries context a chat task does not.
    if (!origin || origin.botId !== botId || origin.groupId || origin.parentTaskId || (origin.origin ?? 'chat') !== 'chat') {
      throw new AppError('要重新发送的消息不存在', 404);
    }
    if (origin.messageRecalledAt) throw new AppError('这条消息已撤回，不能重新发送', 409);
    if (origin.steerFrom || origin.supersededBy) throw new AppError('这次要求已经修改过，请在聊天里发出新的请求', 409);
    if (origin.simulationRetryOf) throw new AppError('这次只读重答不能重新发送，请在聊天里发出新的请求', 409);
    if (origin.status !== 'failed' && origin.status !== 'cancelled') throw new AppError('这条消息还没有结束，不能重新发送', 409);
    // Running the request again would repeat what it already saved (a second Bot, plan or hand-off).
    if (origin.createdBotId || origin.routineResult || taskDelegations(origin).length ||
      this.deliverableService?.forTask(origin.taskId)?.page) {
      throw new AppError('这条消息的操作已经保存，请用“重试回复”只补回复', 409);
    }
    if (options.noteIds || options.attachmentIds?.length || options.quoteMessageId || options.revisionOf
      || options.pageReference || options.digestItemIndex !== undefined) {
      throw new AppError('重新发送沿用原消息的资料、附件和引用，不能另带');
    }
    return origin;
  }

  /**
   * Whether a chat send got in, by its request id: the composer asks this about a send whose answer was lost, instead
   * of sending it again, which would admit it now if it never got in.
   */
  admittedRequest(botId: string, requestId: string): TaskRecord {
    const admitted = this.store.onceResult<TaskRecord>(`message:${text(requestId, '请求标识', 160)}`);
    if (!admitted || admitted.botId !== botId) throw new AppError('这条消息没有送达', 404);
    return this.get(admitted.taskId);
  }

  private webEnabled(botId: string): boolean {
    const caps = this.capabilities?.get(botId) ?? this.store.get<{ web?: boolean }>('bot-capability', botId);
    return caps ? Boolean(caps.web) : WEB_READING_DEFAULT;
  }

  private survivingHistory(source: TaskRecord) {
    const { botId, historyIds: ids = [], summarySnapshot } = source;
    const valid = ids.length ? this.store.survivingMessages(botId, ids) : new Set<string>();
    const latest = summarySnapshot && this.store.get<BotSummary>('bot-summary-latest', botId);
    const same = latest && latest.throughSeq === summarySnapshot?.throughSeq && latest.version === summarySnapshot.version
      && latest.content === summarySnapshot.content;
    // A legacy task without provenance cannot safely distinguish a recalled line from another with identical text.
    return {
      history: source.history.filter((_, index) => valid.has(ids[index])),
      historyIds: ids.filter(id => valid.has(id)),
      summarySnapshot: same ? summarySnapshot : undefined,
    };
  }

  /** Commit the cancellation intent, new input and receipt together. Dispatch waits for the old run to stop. */
  steer(botId: string, sourceId: string, revision: number, content: string, requestId: string): TaskRecord {
    content = text(content, '本次调整', MESSAGE_MAX);
    requestId = text(requestId, '请求标识', 160);
    const signature = JSON.stringify({ botId, steerFrom: sourceId, revision, content });
    const admitted = this.store.once(`message:${requestId}`, signature, () => {
      const source = this.get(sourceId);
      if (source.botId !== botId || source.groupId || source.parentTaskId) throw new AppError('任务不存在', 404);
      if (source.revision !== revision || !canSteer(source) || this.children(sourceId).length
        || this.deliverableService?.forTask(sourceId) || this.bots.get(botId).status !== 'active'
        || this.store.db.prepare('SELECT 1 FROM command_runs WHERE task_id=? LIMIT 1').get(sourceId)) {
        throw new AppError('任务已变化、已结束或已开始操作。请查看最新状态，原任务未被修改。', 409);
      }
      const remaining = source.maxRequests - this.store.calls(source.runId);
      if (remaining < 1) throw new AppError('这次任务的模型预算已用完，无法继续修改。原任务未被修改。', 409);
      const current = this.freezeConnectorContext(botId, source.appSource).connectorGrants ?? [];
      const connectorGrants = source.connectorGrants?.flatMap(grant => {
        const active = current.find(item => item.connectorId === grant.connectorId
          && item.principalKey === grant.principalKey && item.connectionRevision === grant.connectionRevision);
        const resources = grant.resources.filter(resource => active?.resources.includes(resource));
        return resources.length ? [{ ...grant, resources }] : [];
      });
      if (source.appSource && !connectorGrants?.length) throw new AppError('原资料的授权已变化，请重新选择。', 409);
      const memoryContext = source.memoryContext?.filter(memory => {
        const key = memory.shared ? SHARED_MEMORY_KIND : 'bot-memory';
        const current = this.store.get<BotMemory>(key, memory.id);
        return current && (memory.shared || current.botId === botId) && current.revision === memory.revision && currentMemory(current);
      });
      const taskId = randomUUID();
      const now = new Date().toISOString();
      const prompt = text(source.prompt + CORRECTION_SEPARATOR + content, '修改后的完整要求', MESSAGE_MAX);
      const enabled = frozenSkills(this.store, botId);
      const skillSnapshot = source.skillSnapshot?.filter(skill =>
        enabled.some(item => item.skillId === skill.skillId && item.revision === skill.revision));
      // Copy only the original inputs. Do not re-select notes, consume drafts, or pick up new grants.
      const task: TaskRecord = {
        taskId, runId: taskId, botId, origin: 'chat', revision: revision + 1, steerFrom: sourceId, waitingForStop: true,
        prompt, createdAt: now, updatedAt: now, phase: '已收到修改，正在停止原任务', status: 'queued',
        maxRequests: remaining, delayMs: source.delayMs, model: source.model, modelRoute: source.modelRoute,
        botSnapshot: source.botSnapshot, ...this.survivingHistory(source),
        libraryContext: source.libraryContext, librarySnapshot: source.librarySnapshot, quote: source.quote,
        memoryContext, skillSnapshot, capabilities: { web: Boolean(source.capabilities?.web && this.webEnabled(botId)) },
        routineContext: source.routineContext, delegationContext: source.delegationContext,
        goalContext: source.goalContext, goalsOmitted: source.goalsOmitted, goalAssignment: source.goalAssignment,
        appSource: source.appSource, appSourceReceipt: source.appSourceReceipt, connectorGrants,
      };
      this.assertAdmissible(task);
      this.markCancelling(sourceId);
      this.patch(sourceId, { supersededBy: taskId });
      this.store.put('task', taskId, task);
      this.store.message(botId, 'user', content, taskId);
      this.store.db.prepare('INSERT INTO outbox VALUES(?,?,?)').run(taskId, taskId, 'pending');
      return { taskId, botId };
    });
    return this.get(admitted.taskId);
  }

  private resolveRevision(botId: string, revisionOf: string) {
    if (!this.deliverableService) throw new AppError('成果不存在或不属于这个助手', 404);
    return this.deliverableService.resolve(botId, revisionOf);
  }
  retrySimulation(sourceTaskId: string, requestId: string): TaskRecord {
    requestId = text(requestId, '请求标识', 160);
    const admitted = this.store.once(`simulation-retry:${requestId}`, JSON.stringify({ sourceTaskId }), () => {
      const source = this.get(sourceTaskId);
      if (source.messageRecalledAt) throw new AppError('这条消息已撤回', 409);
      if (!canRetrySimulation(source)) throw new AppError('只能重新回答已完成且没有执行操作的模拟聊天消息', 409);
      const bot = this.bots.get(source.botId);
      if (bot.status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
      // One admission survives lost responses, repeated connection callbacks and host restarts.
      if (source.simulationRetryTaskId) return this.get(source.simulationRetryTaskId);
      if (source.appSource) this.freezeConnectorContext(source.botId, source.appSource);
      const taskId = randomUUID();
      const now = new Date().toISOString();
      const task: TaskRecord = {
        taskId, runId: taskId, botId: source.botId, revision: 1,
        prompt: source.prompt, botSnapshot: structuredClone(source.botSnapshot),
        history: structuredClone(source.history), status: 'queued', phase: '正在用真实模型重新回答',
        maxRequests: this.maxRequests ?? readBudgetSettings(this.store).perTaskRequests,
        delayMs: this.delayMs, createdAt: now, updatedAt: now, origin: 'chat', simulationRetryOf: source.taskId,
        libraryContext: structuredClone(source.libraryContext ?? []),
        librarySnapshot: structuredClone(source.librarySnapshot ?? []),
        capabilities: structuredClone(source.capabilities ?? { web: false }),
        connectorGrants: structuredClone(source.connectorGrants ?? []),
        ...(source.appSource ? { appSource: { ...source.appSource }, appSourceReceipt: source.appSourceReceipt } : {}),
        skillSnapshot: structuredClone(source.skillSnapshot ?? []),
        memoryContext: structuredClone(source.memoryContext ?? []),
        ...(source.pageReference ? { pageReference: this.reusePageReference(source.pageReference) } : {}),
        ...(source.quote ? { quote: structuredClone(source.quote) } : {}),
        ...(source.summarySnapshot ? { summarySnapshot: structuredClone(source.summarySnapshot) } : {}),
        ...(source.sourceContext ? { sourceContext: structuredClone(source.sourceContext) } : {}),
        ...(source.userAnswers ? { userAnswers: structuredClone(source.userAnswers) } : {}),
        ...(source.goalAssignment ? { goalAssignment: structuredClone(source.goalAssignment) } : {}),
        ...(source.goalContext ? { goalContext: structuredClone(source.goalContext) } : {}),
        ...(source.goalsOmitted !== undefined ? { goalsOmitted: source.goalsOmitted } : {}),
      };
      this.freezeModel(task);
      const availability = this.modelAvailability?.();
      if (availability) assertModelAdmissible(availability);
      if (!isLiveTask(task)) {
        throw new ModelAdmissionError(MODEL_NOT_CONNECTED_CODE, '请先连接一个可用的真实模型');
      }
      this.store.put('task', taskId, task);
      this.patch(source.taskId, { simulationRetryTaskId: taskId });
      this.store.message(source.botId, 'system', '正在用真实模型重新回答，已保存的操作不会重复执行。', taskId);
      this.store.db.prepare('INSERT INTO outbox VALUES(?,?,?)').run(taskId, taskId, 'pending');
      return task;
    });
    const task = this.get(admitted.taskId);
    if (task.messageRecalledAt) throw new AppError('这条消息已撤回', 409);
    return task;
  }

  retryReply(sourceTaskId: string, requestId: string) {
    requestId = text(requestId, '请求标识', 160);
    const admitted = this.store.once(`reply:${requestId}`, JSON.stringify({ sourceTaskId }), () => {
      const source = this.get(sourceTaskId);
      const deliverable = this.deliverableService?.forTask(sourceTaskId);
      const page = deliverable?.page;
      if ((!source.routineResult && !page) || source.origin === 'reply' || !['failed', 'cancelled'].includes(source.status)) {
        throw new AppError('仅能重新生成已保存操作的未完成回复', 409);
      }
      const savedLabel = page ? '文档' : '计划操作';
      const parent = page && !source.groupId && source.parentTaskId ? this.get(source.parentTaskId) : undefined;
      if (parent?.messageRecalledAt) throw new AppError('原交办消息已撤回', 409);
      const replyBotId = parent?.botId ?? source.botId;
      const bot = this.bots.get(replyBotId);
      if (bot.status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
      if (source.replyStatus === 'succeeded') throw new AppError('聊天回复已完成，无需再次生成', 409);
      if (source.messageRecalledAt) throw new AppError('这条消息已撤回', 409);
      if (source.replyRetryTaskId) {
        const pending = this.get(source.replyRetryTaskId);
        if (pending.replyRetryOf !== sourceTaskId || pending.botId !== replyBotId) throw new AppError('聊天回复重试关系无效', 409);
        if (['queued', 'running'].includes(pending.status)) return pending;
      }
      const taskId = randomUUID(), now = new Date().toISOString();
      const receipt = deliverable?.page
        ? { id: deliverable.id, title: deliverable.title, version: deliverable.version, saved: true }
        : source.routineResult;
      const replyInstruction = '用一句简短中文确认实际结果。不要重新执行操作、调用工具或猜测当前状态。';
      const task: TaskRecord = { taskId, runId: taskId, botId: replyBotId, revision: 1,
        prompt: `请只根据以下已保存的${savedLabel}回执，${replyInstruction}已保存回执：${JSON.stringify(receipt)}`,
        botSnapshot: bot, history: [], libraryContext: [], routineContext: [],
        status: 'queued', phase: '正在重新生成聊天回复', maxRequests: this.maxRequests ?? readBudgetSettings(this.store).perTaskRequests,
        delayMs: this.delayMs, createdAt: now, updatedAt: now,
        origin: 'reply', replyRetryOf: sourceTaskId,
        ...(source.goalAssignment ? { goalAssignment: structuredClone(source.goalAssignment) } : {}),
        ...(source.routineResult ? { routineResult: structuredClone(source.routineResult) } : {}),
        ...(source.groupId ? { groupId: source.groupId } : {}),
      };
      this.freezeModel(task);
      this.assertAdmissible(task);
      this.store.put('task', taskId, task);
      this.store.message(conversationOf(task), 'system', `正在重新生成聊天回复，已保存的${savedLabel}不会重复执行。`, taskId);
      this.store.db.prepare('INSERT INTO outbox VALUES(?,?,?)').run(taskId, taskId, 'pending');
      this.patch(sourceTaskId, {
        replyRetryTaskId: taskId, replyStatus: 'retrying', phase: `${savedLabel}已保存 · 正在重新生成回复`,
      });
      return task;
    });
    return this.get(admitted.taskId);
  }
  get(id: string): TaskRecord {
    const task = this.store.get<TaskRecord>('task', id);
    if (!task) throw new AppError('任务不存在', 404);
    return task;
  }
  getMany(ids: readonly string[], missing: 'reject' | 'ignore' = 'reject'): TaskRecord[] {
    const tasks = this.store.listByIds<TaskRecord>('task', ids);
    if (missing === 'reject' && tasks.length !== ids.length) throw new AppError('任务不存在', 404);
    return tasks;
  }
  active(): TaskRecord[] {
    return this.store.listWhere<TaskRecord>('task', { status: ['queued', 'running'] });
  }
  children(parentTaskId: string): TaskRecord[] {
    return this.store.listWhere<TaskRecord>('task', { parentTaskId });
  }
  childrenFor(parents: readonly TaskRecord[]): TaskRecord[] {
    return this.store.listByIds<TaskRecord>('task', parents.map(task => task.taskId), 'parentTaskId');
  }
  list(botId?: string): TaskRecord[] {
    return botId ? this.store.listWhere<TaskRecord>('task', { botId }) : this.store.list<TaskRecord>('task');
  }
  chat(botId: string) {
    this.bots.get(botId);
    return this.store.chat(botId);
  }
  chatPage(botId: string, limit: number) {
    this.bots.get(botId);
    return this.store.chatPage(botId, limit);
  }
  /**
   * A run's 动态 card: once per run, only in the user's own chat or a plan run, with plain web links. A replay of the
   * same items (a host killed after the commit) answers as the first call did.
   */
  publishDigest(taskId: string, items: DigestItem[]): TaskRecord {
    return this.store.transaction(() => {
      const task = this.get(taskId);
      if (task.mailSnapshot || task.fromCard || !DIGEST_ORIGINS.includes(task.origin ?? 'chat')) {
        throw new AppError('这里不能发布动态', 409);
      }
      if (!items.length || items.length > DIGEST_ITEMS_MAX) throw new AppError(`动态需要 1 到 ${DIGEST_ITEMS_MAX} 条`);
      const normalized = items.map(digestItem);
      const digestRequestFingerprint = contentHash(JSON.stringify(normalized));
      if (task.digest) {
        if (task.digestRequestFingerprint) {
          if (task.digestRequestFingerprint === digestRequestFingerprint) return task;
        } else {
          // Older records lost the model's verified flag. Compare all recoverable fields, keep the saved result,
          // then bind this first matching replay so later flag changes are conflicts too.
          const withoutVerification = (entries: DigestItem[]) => entries.map(item => ({
            ...item, source: { ...item.source, verified: false },
          }));
          if (JSON.stringify(withoutVerification(task.digest.map(digestItem))) === JSON.stringify(withoutVerification(normalized))) {
            return this.patch(taskId, { digestRequestFingerprint });
          }
        }
        throw new AppError('本轮已经发布过动态', 409);
      }
      // Only the page actually landed on counts: a redirect to a sign-in or paywall page was not read.
      const read = new Set(this.store.fetchedPages(task.botId, task.taskId).map(page => samePage(page.finalUrl)));
      const digest = normalized.map(item => ({
        ...item, source: { ...item.source, verified: item.source.verified && read.has(samePage(item.source.url)) },
      }));
      return this.patch(taskId, { digest, digestRequestFingerprint });
    });
  }
  patch(id: string, patch: Partial<TaskRecord>) {
    const current = this.get(id);
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    this.store.put('task', id, next);
    return next;
  }
  private settleReply(task: TaskRecord, status: 'succeeded' | 'failed', error?: string, modelFailure?: TaskRecord['modelFailure']) {
    if (!task.replyRetryOf) return;
    const source = this.get(task.replyRetryOf);
    if (source.replyRetryTaskId !== task.taskId) return;
    const savedLabel = this.deliverableService?.forTask(source.taskId)?.page ? '文档' : '计划操作';
    this.patch(source.taskId, {
      replyStatus: status,
      phase: `${savedLabel}已保存 · ${status === 'succeeded' ? '聊天回复已完成' : '回复未完成'}`,
      ...(status === 'failed' ? { ...(error ? { error } : {}), ...(modelFailure ? { modelFailure } : {}) } : {}),
    });
  }
  /**
   * Searches this assistant's own chat from before the request (R4-01): never another assistant, never recalled
   * messages or their replies, and never what the user said after the request was sent.
   */
  searchConversation(taskId: string, input: ConversationSearch): { hits: ConversationHit[]; total: number; note?: string } {
    const task = this.get(taskId);
    // The registry already hides the tool elsewhere; this keeps the boundary if a task ever reaches it anyway.
    if ((task.origin ?? 'chat') !== 'chat' || task.sourceContext) throw new AppError(CONVERSATION_SEARCH_CHAT_ONLY, 409);
    const terms = text(input.query, '检索词', CONVERSATION_QUERY_MAX).toLowerCase().split(/\s+/u).filter(Boolean);
    for (const day of [input.from, input.to]) {
      if (day !== undefined && !isShanghaiDay(day)) throw new AppError('日期应为有效的日期（YYYY-MM-DD）');
    }
    const asked = this.store.requestSeq(taskId);
    const { messages, total } = this.store.searchMessages(task.botId, {
      before: asked === undefined ? { createdAt: task.createdAt } : { seq: asked },
      excludeTaskId: taskId,
      terms,
      ...(input.from ? { from: new Date(untilEnds(input.from) - DAY_MS).toISOString() } : {}),
      ...(input.to ? { to: new Date(untilEnds(input.to)).toISOString() } : {}),
      limit: CONVERSATION_HITS,
    });
    const hits = messages.map((m): ConversationHit => {
      const origin = m.taskId ? this.store.get<TaskRecord>('task', m.taskId)?.origin : undefined;
      return {
        messageId: m.id, role: m.role === 'user' ? 'user' : 'assistant', createdAt: m.createdAt,
        snippet: snippet(m.content, terms[0]!),
        ...(origin === 'routine' || origin === 'delegation' ? { source: origin } : {}),
      };
    });
    return { hits, total, ...(hits.length ? {} : { note: NO_CONVERSATION_HIT }) };
  }

  /**
   * The plan's latest finished result. Usually its last run; when that one is still going or failed (a 运行一次
   * beside a scheduled run), the newest earlier success, so a watching plan never loses its baseline.
   */
  private previousRun(routineId: string, appSource?: AppSource): TaskRecord['previousRun'] {
    const routine = this.store.get<BotRoutine>('bot-routine', routineId);
    if (!routine) return undefined;
    const last = routine.lastTaskId ? this.store.get<TaskRecord>('task', routine.lastTaskId) : undefined;
    const eligible = (task: TaskRecord) => {
      // Older runs may have only the plan's last-task link. A recorded plan id takes precedence over that link.
      const linked = task.routineExecution ? task.routineExecution.routineId === routineId
        : task.taskId === routine.lastTaskId && (!task.origin || task.origin === 'routine');
      return linked && task.botId === routine.botId && sameAppSource(task.appSource, appSource)
        && watchedIssueNumber(task) === routine.issueWatch?.number
        && (routine.issueWatch ? completeIssueReply(task) : task.status === 'succeeded' && Boolean(task.response));
    };
    const succeeded = last && eligible(last)
      ? last
      // The newest successes of the assistant, still in creation order, so the newest match is the last one.
      : this.store.listWhere<TaskRecord>('task', {
        botId: routine.botId, status: ['succeeded'], order: 'desc', limit: BASELINE_SCAN_TASKS,
      }).findLast(eligible);
    if (!succeeded?.response) return undefined;
    // A digest's items live on the card, not in the reply; the next run compares against their titles and links.
    const digest = succeeded.digest?.map(item => ({ title: item.title, url: item.source.url }));
    return {
      taskId: succeeded.taskId, response: succeeded.response.slice(0, PREVIOUS_RUN_CHARACTERS), ...(digest ? { digest } : {}),
    };
  }

  /** Completion belongs to persisted member tasks, not a model's closing marker or claim. */
  private groupOutcome(task: TaskRecord, status: TaskStatus, response?: string, error?: string) {
    if (task.origin !== 'group' || status === 'cancelled') return { status, response, error, quiet: false };
    const children = this.children(task.taskId);
    // A round that asked a question card hands nothing off (the tools refuse it); the answer re-runs the request.
    if (task.questionId && !children.length && response?.trim()) return { status, response, error, quiet: false };
    const planned = task.groupMentions?.length ? task.groupMentions
      : task.plannedDelegations?.map(member => member.botId) ?? children.map(child => child.botId);
    const outcomes = planned.map(botId => {
      const child = children.find(record => record.botId === botId);
      const name = task.groupMembers?.find(member => member.botId === botId)?.name
        ?? task.plannedDelegations?.find(member => member.botId === botId)?.botName ?? child?.botSnapshot.name ?? '成员';
      const complete = child?.status === 'succeeded' && Boolean(child.response?.trim());
      const refused = task.delegationRefusals?.find(refusal => refusal.botId === botId)?.reason;
      const state = !child ? refused ? `没有开始：${refused}` : '没有开始（未保存执行任务）'
        : child.status === 'succeeded' ? complete ? '已完成' : '回复为空'
        : child.status === 'cancelled' ? '已停止'
        : child.status === 'failed' ? `执行失败${child.error ? `：${child.error}` : '（未提供具体原因）'}`
        : child.status === 'running' ? '尚未完成' : '尚未开始';
      return { complete, line: `${name}：${state}` };
    });
    const incomplete = outcomes.some(outcome => !outcome.complete);
    const trimmed = response?.trim();
    const body = trimmed?.startsWith(NO_CLOSING_MARK) ? trimmed.slice(NO_CLOSING_MARK.length).trim() : trimmed;
    const quiet = status === 'succeeded' && outcomes.length === 1 && children.length === 1 && !incomplete
      && response?.trim() === NO_CLOSING_MARK;
    if (incomplete || status === 'failed') {
      const reason = [
        error,
        ...(incomplete ? outcomes.filter(outcome => !outcome.complete).map(outcome => outcome.line) : []),
        ...(!error && familyCalls(this.store, task) >= task.maxRequests ? ['本次共享模型调用预算已用完'] : []),
      ].filter(Boolean).join('；') || '主持回复失败';
      return {
        status: 'failed' as const,
        error: `群聊交办未完成：${reason}`,
        response: [
          `群聊交办未完成。${outcomes.map(outcome => outcome.line).join('；')}。`,
          reason,
          incomplete
            ? '已完成的结果会保留，没有自动重做。请先查看工作记录和模型预算，确认后另发消息，仅 @ 未完成的成员。'
            : outcomes.length ? '成员的结果会保留，不必重新交办。请查看工作记录后，请主持重新整理已有结果。'
            : '没有自动重试。请查看工作记录和模型连接后重新发起请求。',
        ].join('\n\n'),
        quiet: false,
      };
    }
    if (quiet || body) return { status, response: quiet ? response : body, error, quiet };
    if (outcomes.length) {
      return { status, response: `${GROUP_STATUS_PREFIX}${outcomes.map(outcome => outcome.line).join('；')}。`, error, quiet: false };
    }
    const empty = '主持没有返回可见回复，请检查工作记录后重试。';
    return { status: 'failed' as const, response: empty, error: empty, quiet: false };
  }

  finish(id: string, status: TaskStatus, response?: string, error?: string, modelFailure?: TaskRecord['modelFailure']) {
    let summarizeBot: string | undefined;
    this.store.transaction(() => {
      const current = this.get(id);
      if (['succeeded', 'failed', 'cancelled'].includes(current.status)) return;
      const outcome = this.groupOutcome(current, status, response, error);
      ({ status, response, error } = outcome);
      const savedPage = this.deliverableService?.forTask(id)?.page;
      const savedOperation = Boolean(current.routineResult || savedPage);
      const finished = this.patch(id, {
        status,
        response,
        error,
        recoveryRetry: undefined,
        ...(modelFailure ? { modelFailure } : {}),
        ...(savedOperation && !current.replyRetryOf ? { replyStatus: status === 'succeeded' ? 'succeeded' : 'failed' } : {}),
        phase: status === 'succeeded'
          ? (isLiveTask(current) ? '模型回复已保存' : '模拟回复已保存')
          : savedPage
          ? '文档已保存 · 回复未完成'
          : status === 'cancelled'
          ? '已取消'
          : current.routineResult
          ? '计划操作已保存 · 回复未完成'
          : '执行失败',
      });
      this.settleReply(current, status === 'succeeded' ? 'succeeded' : 'failed', error, modelFailure ?? current.modelFailure);
      if (response && current.origin !== 'summary' && !outcome.quiet) {
        this.store.message(conversationOf(current), 'assistant', response, id);
      }
      if (status === 'succeeded' && response && !savedPage && current.origin !== 'reply') {
        this.deliverableService?.record(this.get(id), response);
      }
      recordRoutineResult(this.store, current, status, response);
      settleIssueCheck(this.store, finished);
      settleSummary(this.store, finished);
      if (current.origin === 'chat' && status === 'succeeded') summarizeBot = current.botId;
      this.store.db.prepare('UPDATE outbox SET state=? WHERE run_id=?').run('settled', id);
    });
    // A summary has its own admission transaction; it cannot roll back an already completed reply.
    if (summarizeBot) this.summaryService?.maybeAdmit(summarizeBot);
  }
  requestCancel(id: string) {
    this.store.transaction(() => this.markCancelling(id));
  }
  /**
   * Cards the user rewrote before confirming, by the task that proposed them (R4-09). The reply that made the card
   * still quotes the model's draft, so the history says what actually went out, as the user's own words.
   */
  private editedSends(messages: readonly ChatMessage[]): Map<string, string[]> {
    const notes = new Map<string, string[]>();
    // Only the replies in this history window, through their tasks' own card list: never the Bot's whole card log.
    const taskIds = new Set(messages.flatMap(m => (m.role === 'assistant' && m.taskId ? [m.taskId] : [])));
    for (const taskId of taskIds) {
      for (const proposalId of this.store.get<TaskRecord>('task', taskId)?.proposalIds ?? []) {
        const proposal = this.store.get<ActionProposal>('action-proposal', proposalId);
        if (proposal?.tool !== 'connector_write' || proposal.status !== 'confirmed' || !proposal.edit) continue;
        const note = `${EDITED_SEND_NOTE}\n${proposal.edit.finalText}`.slice(0, HISTORY_MESSAGE_CHARACTERS);
        notes.set(taskId, [...(notes.get(taskId) ?? []), note]);
      }
    }
    return notes;
  }

  // Every card the recalled request produced quotes it in its instruction, arguments and summary, so all but the
  // confirmed ones (operations already done) lose those words; a pending card is also dismissed.
  private scrubProposals(task: TaskRecord) {
    const own = this.store.listWhere<ActionProposal>('action-proposal', { botId: task.botId }).filter(p => p.taskId === task.taskId);
    const now = new Date().toISOString();
    for (const proposal of own.filter(p => p.status !== 'confirmed')) {
      this.store.put('action-proposal', proposal.proposalId, {
        ...proposal,
        status: proposal.status === 'pending' ? 'dismissed' : proposal.status,
        args: {},
        instruction: '',
        summary: RECALLED_PROPOSAL,
        updatedAt: now,
      });
    }
  }
  /**
   * A stopped request can no longer be answered, and a recalled answer loses its words like any recalled message;
   * both are saved in the same transaction as the cancel or recall.
   */
  private retireQuestions(task: TaskRecord, recalled: boolean) {
    const cards = this.store.listWhere<UserQuestion>(QUESTION_KIND, { botId: task.botId });
    const now = new Date().toISOString();
    for (const card of cards) {
      const asked = card.taskId === task.taskId && card.status === 'pending';
      const answeredHere = recalled && card.answerTaskId === task.taskId;
      if (!asked && !answeredHere) continue;
      const { answers: _recalled, ...rest } = card;
      this.store.put(QUESTION_KIND, card.questionId, {
        ...(answeredHere ? rest : card),
        status: 'expired',
        revision: card.revision + 1,
        updatedAt: now,
      } satisfies UserQuestion);
    }
  }
  private markCancelling(id: string) {
    const family = [
      this.get(id),
      ...this.children(id).filter(task => ['queued', 'running'].includes(task.status) || task.cancellationPending),
    ];
    for (const task of family) {
      const cancelled = this.patch(task.taskId, {
        status: 'cancelled', cancellationPending: true, recoveryRetry: undefined, phase: '正在停止执行',
      });
      settleIssueCheck(this.store, cancelled);
      settleSummary(this.store, cancelled);
      this.settleReply(cancelled, 'failed', '聊天回复已取消');
      this.store.db.prepare('UPDATE outbox SET state=? WHERE run_id=?').run('cancel_pending', task.runId);
      this.retireQuestions(task, false);
    }
  }
  /**
   * Recalls a message the user typed. The recall and, for a task still in progress, its cancellation intent are
   * saved together; the caller then lets the dispatcher stop the run. Nothing the task already did is undone.
   */
  recall(
    botId: string, messageId: string, conversation = botId,
  ): { message: ChatMessage; task?: TaskRecord; cancel: boolean; alsoStop: string[] } {
    return this.store.transaction(() => {
      const message = this.store.messageById(messageId);
      if (!message || message.botId !== conversation) throw new AppError('消息不存在', 404);
      if (this.bots.get(botId).status !== 'active') throw new AppError('Bot 已归档，不能撤回消息', 409);
      const task = message.taskId ? this.get(message.taskId) : undefined;
      if (message.role !== 'user' || (task && !['chat', 'group'].includes(task.origin ?? 'chat'))) {
        throw new AppError('只能撤回你自己发出的消息', 409);
      }
      const recalledAt = this.store.recallMessage(messageId, conversation, task?.taskId, new Date().toISOString());
      const cancel = Boolean(task && ['queued', 'running'].includes(task.status));
      const recalledIds = new Set([messageId]);
      const recalledTaskIds = new Set<string>();
      const alsoStop = conversation === botId && !message.recalledAt
        ? invalidateSummary(this.store, botId, message.seq ?? 0) : [];
      for (const id of alsoStop) this.markCancelling(id);
      if (task) {
        this.recallTask(task, recalledAt, recalledIds);
        // An answered card's follow-up repeats this request word for word, and a reply retry answers it; both go
        // with it, as do their own follow-ups.
        const derivedTasks = this.derivedTasks(task);
        recalledTaskIds.add(task.taskId);
        for (const derived of derivedTasks) {
          recalledTaskIds.add(derived.taskId);
          if (['queued', 'running'].includes(derived.status)) alsoStop.push(derived.taskId);
          this.recallUserMessages(conversation, derived.taskId, recalledAt, recalledIds);
          this.recallTask(derived, recalledAt, recalledIds);
        }
        // Each assistant the request was handed to holds the user's words as its own first message.
        for (const parent of [task, ...derivedTasks]) {
          for (const child of this.children(parent.taskId).filter(record => record.origin === 'delegation')) {
            const childIds = new Set<string>();
            this.recallUserMessages(child.botId, child.taskId, recalledAt, childIds);
            this.recallTask(child, recalledAt, childIds);
            recalledTaskIds.add(child.taskId);
            this.scrubQuotes(child.botId, childIds, recalledAt);
            // In a group the member's reply is quoted by later group messages, which are the host's tasks; the one
            // scrub of the host's tasks below covers them.
            if (child.groupId) for (const id of childIds) recalledIds.add(id);
          }
        }
      }
      this.scrubQuotes(botId, recalledIds, recalledAt);
      alsoStop.push(...this.scrubPageReferences(recalledTaskIds));
      return {
        message: { ...message, content: '', recalledAt },
        ...(task ? { task: this.get(task.taskId) } : {}),
        cancel,
        alsoStop,
      };
    });
  }
  private recallUserMessages(botId: string, taskId: string, recalledAt: string, recalledIds: Set<string>) {
    for (const id of this.store.taskMessageIds(taskId, 'user')) {
      this.store.recallMessage(id, botId, taskId, recalledAt);
      recalledIds.add(id);
    }
  }

  private recallTask(task: TaskRecord, recalledAt: string, recalledIds: Set<string>) {
    if (!task.messageRecalledAt) this.patch(task.taskId, { messageRecalledAt: recalledAt });
    if (['queued', 'running'].includes(task.status)) this.markCancelling(task.taskId);
    this.scrubProposals(task);
    this.retireQuestions(task, true);
    // The reply to a recalled request leaves the model's history with it, so quotes of that reply go too.
    for (const id of this.store.taskMessageIds(task.taskId, 'assistant')) recalledIds.add(id);
  }
  /** Tasks started from this one: answers to its question cards, its reply retry, and theirs in turn. */
  private derivedTasks(task: TaskRecord): TaskRecord[] {
    const cards = this.store.listWhere<UserQuestion>(QUESTION_KIND, { botId: task.botId });
    // A resent answer is still that answer, so it goes with the request too (a plain resend is its own message).
    const resentAnswers = this.store.listWhere<TaskRecord>('task', { botId: task.botId })
      .filter(candidate => candidate.resendOf && candidate.userAnswers);
    const found = new Map<string, TaskRecord>();
    const queue = [task];
    for (let current = queue.shift(); current; current = queue.shift()) {
      const ids = cards.filter(card => card.taskId === current?.taskId).map(card => card.answerTaskId);
      if (current.replyRetryTaskId) ids.push(current.replyRetryTaskId);
      if (current.simulationRetryTaskId) ids.push(current.simulationRetryTaskId);
      if (current.supersededBy) ids.push(current.supersededBy);
      ids.push(...resentAnswers.filter(candidate => candidate.resendOf === current?.taskId).map(candidate => candidate.taskId));
      for (const id of ids) {
        const derived = id && !found.has(id) ? this.store.get<TaskRecord>('task', id) : undefined;
        if (!derived) continue;
        found.set(derived.taskId, derived);
        queue.push(derived);
      }
    }
    return [...found.values()];
  }
  /** 回复 froze the recalled text into every task that quoted it; they lose it with the message, in the same transaction. */
  private scrubQuotes(botId: string, messageIds: Set<string>, recalledAt: string) {
    for (const quoting of this.store.listWhere<TaskRecord>('task', { botId })) {
      const quote = quoting.quote;
      if (!quote || !messageIds.has(quote.messageId) || quote.recalledAt) continue;
      this.patch(quoting.taskId, { quote: { messageId: quote.messageId, role: quote.role, content: '', recalledAt } });
    }
  }
  private scrubPageReferences(taskIds: ReadonlySet<string>): string[] {
    const candidates = new Map<string, TaskRecord>();
    for (const id of taskIds) {
      const source = this.get(id);
      const parent = source.parentTaskId ? this.get(source.parentTaskId) : undefined;
      const where = source.groupId ? { groupId: source.groupId } : { botId: parent?.botId ?? source.botId };
      for (const task of this.store.listWhere<TaskRecord>('task', where)) {
        candidates.set(task.taskId, task);
        for (const child of this.children(task.taskId)) candidates.set(child.taskId, child);
      }
    }
    const stop: string[] = [];
    for (const task of candidates.values()) {
      if (!task.pageReference || !taskIds.has(task.pageReference.taskId)) continue;
      this.patch(task.taskId, { pageReference: { ...task.pageReference, content: '', title: '' } });
      // A running model already holds the frozen body. Persist cancellation with recall before stopping its process.
      if (['queued', 'running'].includes(task.status)) {
        this.markCancelling(task.taskId);
        stop.push(task.taskId);
      }
    }
    return stop;
  }
  private reusePageReference(reference: TaskRecord['pageReference']): TaskRecord['pageReference'] {
    if (!reference) return undefined;
    (this.pageService ?? new PageService(this.store)).read(reference.id);
    return structuredClone(reference);
  }
  /** 回复: the quoted text is frozen at admission, so a later edit, recall or page cut cannot change what the model read. */
  private frozenQuote(conversation: string, messageId: string, digestItemIndex?: number): MessageQuote {
    const quoted = this.store.messageById(messageId);
    if (!quoted || quoted.botId !== conversation) throw new AppError('引用的消息不存在', 404);
    if (quoted.recalledAt) throw new AppError('引用的消息已撤回，不能引用', 409);
    if (quoted.role === 'system') throw new AppError('只能引用聊天里的消息', 409);
    const request = quoted.taskId ? this.store.get<TaskRecord>('task', quoted.taskId) : undefined;
    if (request?.messageRecalledAt) throw new AppError('这条回复的请求已撤回，不能引用', 409);
    if (digestItemIndex !== undefined) {
      const item = request?.digest?.[digestItemIndex];
      if (quoted.role !== 'assistant' || request?.botId !== conversation || !item) {
        throw new AppError('引用的动态条目不存在', 404);
      }
      return { messageId, role: quoted.role, digestItemIndex, content: digestMarkdown([item]) };
    }
    const content = quoted.content.slice(0, QUOTE_MAX_CHARACTERS);
    return { messageId, role: quoted.role, content, ...(content.length < quoted.content.length ? { truncated: true as const } : {}) };
  }
  /** 表情回应: one emoji per message, saved and shown; it never enters history, summaries or a model's input. */
  react(botId: string, messageId: string, emoji: string | null): ChatMessage {
    if (emoji !== null && !isReactionEmoji(emoji)) throw new AppError('只能用这几个表情回应');
    return this.store.transaction(() => {
      const message = this.store.messageById(messageId);
      if (!message || message.botId !== botId) throw new AppError('消息不存在', 404);
      if (this.bots.get(botId).status !== 'active') throw new AppError('Bot 已归档，不能回应消息', 409);
      if (message.recalledAt) throw new AppError('这条消息已撤回', 409);
      if (message.role === 'system') throw new AppError('只能对聊天里的消息回应', 409);
      this.store.reactToMessage(messageId, botId, message.taskId, emoji);
      const { reaction: _previous, ...rest } = message;
      return emoji ? { ...rest, reaction: emoji } : rest;
    });
  }
  settleCancel(id: string) {
    this.store.transaction(() => {
      const successor = this.get(id).supersededBy;
      if (successor) {
        const next = this.get(successor);
        if (next.steerFrom === id && next.status === 'queued' && next.waitingForStop) {
          this.patch(successor, { waitingForStop: undefined, phase: '已更新要求，等待执行' });
        }
      }
      const savedPage = this.deliverableService?.forTask(id)?.page;
      this.patch(id, {
        cancellationPending: false, recoveryRetry: undefined,
        phase: savedPage ? '文档已保存 · 回复已取消' : '已取消',
        ...(savedPage ? { replyStatus: 'failed' } : {}),
      });
      this.settleReply(this.get(id), 'failed', '聊天回复已取消');
      this.store.db.prepare('UPDATE outbox SET state=? WHERE run_id=?').run('settled', id);
    });
  }
  steps(taskId: string): TaskStep[] {
    return listTaskSteps(this.store, taskId);
  }
  async waitForSettled(
    taskId: string,
    signal?: AbortSignal
  ): Promise<TaskRecord> {
    const current = this.get(taskId);
    if (!['queued', 'running'].includes(current.status)) {
      return current;
    }
    if (signal?.aborted) {
      throw new Error('任务等待已取消');
    }
    return new Promise<TaskRecord>((resolve, reject) => {
      let unsubscribe: (() => void) | undefined;
      const cleanup = () => {
        unsubscribe?.();
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(new Error('任务等待已取消'));
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const check = () => {
        try {
          const task = this.get(taskId);
          if (!['queued', 'running'].includes(task.status)) {
            cleanup();
            resolve(task);
          }
        } catch (err) {
          cleanup();
          reject(err);
        }
      };
      unsubscribe = this.store.onEvent(check);
      check();
    });
  }
}

function snippet(content: string, term: string): string {
  const at = Math.max(0, content.toLowerCase().indexOf(term));
  let start = Math.max(0, at - SNIPPET_BEFORE);
  let end = Math.min(content.length, at + term.length + SNIPPET_AFTER);
  // Cutting between the two halves of a surrogate pair (an emoji) leaves broken text.
  if (isLowSurrogate(content.charCodeAt(start))) start += 1;
  if (isLowSurrogate(content.charCodeAt(end))) end -= 1;
  return `${start > 0 ? '…' : ''}${content.slice(start, end)}${end < content.length ? '…' : ''}`;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
