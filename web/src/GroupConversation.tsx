import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  MESSAGE_MAX, type ActionProposal, type BotAttachment, type BotDefinition, type ChatMessage, type TaskRecord,
} from '../../src/contracts/domain';
import { CONFIRMED_CARD_SPEAKER, GROUP_MEMBER_MAX, GROUP_STATUS_PREFIX, type GroupListing } from '../../src/contracts/group-chat';
import { composing } from '../../src/contracts/shortcuts';
import type { Deliverable } from '../../src/contracts/deliverable';
import type { PageDetail } from '../../src/contracts/pages';
import { PageCard } from './PageCard';
import { PageStage } from './PageStage';
import { rememberPageRevision, selectPageRevision, type PageRevisionTurn } from './page-live-version';
import {
  api,
  ApiError,
  availabilityFromAdmissionError,
  isModelAdmissionError,
  type ModelAvailability,
} from './api';
import { AttachmentChips } from './AttachmentChips';
import {
  editGroupDraft, groupMessage, groupSendAttempt, mentionOrder, neverAdmitted, pickGroupMember, restoreGroupDraft,
  staleGroupSend, type GroupDraft,
} from './group-composer';
import { Avatar } from './ChatMessages';
import { dayKey, dayLabel, isNearBottom } from './chat-timeline';
import { Icon } from './icons';
import { ACCEPTED_FILES, readLibraryFile } from './library-import';
import { MessageActions, ComposerQuote, RecallDialog } from './MessageActions';
import { MessageContent } from './MessageContent';
import { ProposalCard } from './ProposalCard';
import { CommandCard } from './CommandCard';
import type { CommandRun } from '../../src/computer/commands.js';
import type { CommandDecision } from '../../src/computer/capability.js';
import { QuestionCard } from './QuestionCard';
import type { UserQuestion } from '../../src/contracts/questions';
import { newRequestId } from './request-id';
import { friendlyTaskError, recoveryStatusText, type PresentedTask } from './task-outcome';

const OLDER_THAN_PAGE = '这条回复在更早的记录里：群聊只显示最近 200 条消息。成果里的“预览与版本”可以看全文。';
const COMPOSER_MIN_HEIGHT = 44;
const COMPOSER_MAX_HEIGHT = 120;
/** "@研" before the caret: the mention being typed. */
const TYPING_MENTION = /@([^\s@]*)$/u;
const costNote = (host: string) => `没有 @ 时 ${host} 回答；被 @ 的每位助手各用至少 1 次模型请求，共用这条消息的请求上限。`;

type GroupChatPayload = GroupListing & {
  messages: ChatMessage[];
  tasks: TaskRecord[];
  delegatedTasks: TaskRecord[];
  proposals: ActionProposal[];
  /** Local commands of the message and its members (approval cards). */
  commands: CommandRun[];
  /** Results the user saved from this page of the group (and ones removed again). */
  deliverables: Deliverable[];
  pages: Deliverable[];
  /** Question cards the host asked in this group. */
  questions: UserQuestion[];
  hasMore: boolean;
};

type GroupConversationProps = {
  listing: GroupListing;
  pageDetail?: PageDetail;
  onOpenPage?: (page: Deliverable) => void;
  onReviewPage?: (page: Deliverable) => void;
  onPageUpdated?: (page: Deliverable) => void;
  onPageRevisionAdmitted?: (task: TaskRecord) => void;
  onClosePage?: () => void;
  onExportPage?: (format: 'md' | 'html') => Promise<void>;
  /** Bumped by the app when product events may have changed this group. */
  tick: number;
  /**
   * A message to bring into view once loaded: a host's reply (a result, a proposal or question card under it) or the
   * user's message (a command card, the host's or a member's, is shown under it).
   */
  focus?: { taskId: string; part: 'assistant' | 'user' };
  onFocused?: () => void;
  onChanged: () => void;
  onError: (message: string) => void;
  /** The app's error banner, shown above the composer like in an assistant's chat. */
  banner?: ReactNode;
  /** The real model status, below the composer like in an assistant's chat. */
  strip?: ReactNode;
  /** Structured host model availability, so blocked sends open Settings directly without losing draft state. */
  availability?: ModelAvailability;
  onRequireModel?: (availability?: ModelAvailability) => void;
  /** Incremented when Settings returns focus to this group's composer after connecting a model. */
  returnFocusTick?: number;
  /** Whether this page is served to the host Mac, the only place commands can be approved or stopped. */
  computerLocal: boolean;
  onDecideCommand: (id: string, decision: CommandDecision) => Promise<void>;
  onStopCommand: (id: string) => Promise<void>;
};

const time = (iso: string) => new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' });
const active = (task: TaskRecord) => task.status === 'queued' || task.status === 'running';

function isMessageVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest('[inert], [hidden]')) return false;
  if (typeof element.checkVisibility === 'function') {
    return element.checkVisibility({ visibilityProperty: true });
  }
  return getComputedStyle(element).visibility !== 'hidden';
}

// A per-viewer convenience: storage may be unavailable (private window, server rendering), and then the draft is empty.
function storedDraft(key: string): string {
  try {
    return globalThis.localStorage?.getItem(key) ?? '';
  } catch {
    return '';
  }
}

type ComposerKey = { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number };

/**
 * What a key does in the group composer. The @ list is a combobox (WAI-ARIA APG): focus stays in the text field, so
 * its keys are handled here rather than by the shared useDismiss, whose menus move focus to their items. Keys pressed
 * while an input method composes belong to it (the shared composing() guard), Escape and Enter included.
 */
export function composerKey(event: ComposerKey, listOpen: boolean): 'next' | 'previous' | 'choose' | 'close' | 'send' | undefined {
  if (composing(event)) return undefined;
  if (listOpen) {
    if (event.key === 'ArrowDown') return 'next';
    if (event.key === 'ArrowUp') return 'previous';
    if (event.key === 'Enter' || event.key === 'Tab') return 'choose';
    if (event.key === 'Escape') return 'close';
  }
  return event.key === 'Enter' && !event.shiftKey ? 'send' : undefined;
}

type ProgressProps = { parent: TaskRecord; children: TaskRecord[]; members: BotDefinition[]; host: BotDefinition; cancelling?: string;
  onStop: (taskId: string) => void };

/**
 * The message's members that have not replied yet: the one working with its own 停止, then who waits their turn or
 * never started. A member's reply replaces its row; the host's own work shows as one line.
 */
export function GroupProgress({ parent, children, members, host, cancelling, onStop }: ProgressProps) {
  const replied = (child: TaskRecord) => child.status === 'succeeded';
  const rows = children.filter(child => !replied(child));
  const started = new Set(children.map(child => child.botId));
  const waiting = (parent.groupMentions ?? []).filter(id => !started.has(id))
    .map(id => members.find(bot => bot.botId === id)?.name ?? parent.groupMembers?.find(m => m.botId === id)?.name ?? '助手');
  const working = children.some(active);
  return (
    <>
      {rows.map(child => {
        const bot = members.find(candidate => candidate.botId === child.botId) ?? child.botSnapshot;
        const stopping = cancelling === child.taskId || Boolean(child.cancellationPending);
        const state = recoveryStatusText(child) ?? (
          child.status === 'queued' ? '等待开始' : child.status === 'running' ? '正在输入…'
            : child.status === 'cancelled' ? '已停止' : friendlyTaskError(child as PresentedTask) ?? '没有完成'
        );
        return (
          <div className="group-say" key={child.taskId}>
            <Avatar bot={bot} presence={child.status === 'queued' || child.status === 'running' ? child.status : undefined}/>
            <div className="group-say-body">
              <p className="group-who"><strong>{child.botSnapshot.name}</strong></p>
              <div className="running-task-head group-working" role="status">
                <span>{state}</span>
                {active(child) && (
                  <button
                    type="button"
                    className="inline-cancel-button"
                    aria-label={`停止 ${child.botSnapshot.name}`}
                    disabled={stopping}
                    onClick={() => onStop(child.taskId)}
                  >
                    {stopping ? '正在停止…' : '停止'}
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
      {waiting.length > 0 && active(parent) && working && <p className="delegation-queue">接下来：{waiting.join('、')} · 等前面的助手完成</p>}
      {waiting.length > 0 && !active(parent) && <p className="delegation-queue">没有开始：{waiting.join('、')}</p>}
      {active(parent) && !working && (
        <div className="group-say">
          <Avatar bot={host} presence="running"/>
          <div className="group-say-body">
            <p className="group-who"><strong>{host.name}</strong><span className="group-tag">主持</span></p>
            <div className="running-task-head group-working" role="status">
              <span>{recoveryStatusText(parent) ?? '正在处理'}</span>
            </div>
          </div>
        </div>
      )}
      {parent.status === 'cancelled' && !children.length && <p className="task-stopped-note">已停止，这条消息不会继续。</p>}
    </>
  );
}

/** A prior member may have returned only its status; that is not a reply the next member could read. */
export function groupReferenceNote(prior: TaskRecord['priorDelegations']): string | undefined {
  const replied = prior?.filter(entry => entry.response?.trim()).map(entry => entry.botName) ?? [];
  const statuses = prior?.filter(entry => !entry.response?.trim()).map(entry => {
    if (entry.status === 'cancelled') return `${entry.botName}已停止，未提供回复`;
    if (entry.status === 'failed') return `${entry.botName}未完成，未提供回复`;
    return `${entry.botName}未提供回复`;
  }) ?? [];
  const notes = [...(replied.length ? [`参考了${replied.join('、')}的回复`] : []), ...statuses];
  return notes.length ? notes.join('；') : undefined;
}

/** A finished reply of a message that still stands; the server makes the same check. */
export function savable(record: TaskRecord, parent?: TaskRecord): boolean {
  const said = record.response?.trim() ?? '';
  const status = record.origin === 'group' && said.startsWith(GROUP_STATUS_PREFIX);
  // A round that asked a question card did no work yet; its line only points at the card.
  return record.status === 'succeeded' && Boolean(said) && !status && !record.questionId && !record.messageRecalledAt
    && !parent?.messageRecalledAt;
}

/**
 * 继续修改 @-names the result's author, so only an active member's reply in an open group offers it: the host is never
 * @-named, and an archived member cannot be.
 */
export function reworkable(
  record: Pick<TaskRecord, 'botId'>, members: readonly Pick<BotDefinition, 'botId' | 'status'>[], open: boolean,
): boolean {
  return open && members.some(bot => bot.botId === record.botId && bot.status === 'active');
}

/** Old cards use the same root's latest saved/published Page, never a candidate revision. */
export function groupPageProjection(taskId: string | undefined, pages: readonly Deliverable[]) {
  const visible = pages.filter(page => Boolean(page.page) || page.excluded === false);
  const page = visible.find(candidate => candidate.taskId === taskId);
  if (!page) return undefined;
  const latest = visible.filter(candidate => candidate.rootId === page.rootId).reduce((best, candidate) => {
    if (candidate.version !== best.version) return candidate.version > best.version ? candidate : best;
    return candidate.createdAt > best.createdAt ? candidate : best;
  }, page);
  return { page, latest, updated: page.id !== latest.id };
}

/** A published document survives a missing/failed final conversational reply. */
export function groupPageMessages(messages: readonly ChatMessage[], pages: readonly Deliverable[]): ChatMessage[] {
  const missing: ChatMessage[] = pages.filter(page => page.page
    && !messages.some(message => message.role === 'assistant' && message.taskId === page.taskId))
    .map(page => ({
      id: `page:${page.id}`, botId: page.botId, role: 'assistant', taskId: page.taskId,
      content: page.page?.content ?? '', createdAt: page.createdAt,
    }));
  return [...messages, ...missing].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

type GroupReplyContentProps = {
  taskFor?: (taskId: string) => TaskRecord | undefined;
  content: string; taskId?: string; pages: readonly Deliverable[]; savable: boolean; busy: boolean;
  onOpen: (page: Deliverable) => void; onSave: () => void; onReply?: () => void;
};

export function GroupReplyContent(props: GroupReplyContentProps) {
  const { content, taskId, pages, savable, busy, onOpen, onSave, onReply } = props;
  const projected = groupPageProjection(taskId, pages);
  if (projected) {
    const explanation = projected.page.page && content !== projected.page.page.content;
    return <>
      {explanation && <div className="message-bubble">
        <div className="message-body">
          <MessageContent content={content} trailing={
            <button className="inline-page" onClick={() => onOpen(projected.latest)}>{projected.latest.title}</button>
          } />
        </div>
      </div>}
      <PageCard
        task={props.taskFor?.(projected.latest.taskId)}
        page={projected.latest} preview={projected.page.page?.content ?? content}
        updated={projected.updated} onOpen={onOpen}
      />
    </>;
  }
  return <>
    <div className="message-bubble">
      <div className="message-body"><MessageContent content={content}/></div>
      <MessageActions content={content} onReply={onReply}/>
    </div>
    {savable && <div className="result-save-action">
      <button type="button" disabled={busy} onClick={onSave}>{busy ? '正在保存…' : '保存为成果'}</button>
    </div>}
  </>;
}

type CompanionFeedback = {
  user: string;
  speaker: string;
  reply?: string;
  status?: string;
  updated: boolean;
};

/** Only a user turn in this conversation grants a place in the document's companion. */
export function pageCompanionFeedback(
  page: Deliverable, conversationId: string, tasks: readonly TaskRecord[], messages: readonly ChatMessage[],
  pages: readonly Deliverable[], delegatedTasks: readonly TaskRecord[] = [],
): CompanionFeedback | undefined {
  const belongs = (task: TaskRecord) => page.groupId
    ? task.groupId === page.groupId && `group:${task.groupId}` === conversationId
    : !task.groupId && task.botId === conversationId;
  const candidates = tasks.filter(task => belongs(task) && !task.messageRecalledAt
    && task.pageReference?.rootId === page.rootId);
  const user = messages.findLast(message => message.role === 'user' && !message.recalledAt
    && candidates.some(task => task.taskId === message.taskId));
  const parent = candidates.find(task => task.taskId === user?.taskId);
  if (!parent || !user) return undefined;
  // Children do not carry conversationId; their frozen parent link and group bind them to this user turn.
  const children = delegatedTasks.filter(task => task.parentTaskId === parent.taskId && task.groupId === parent.groupId);
  const round = [parent, ...children];
  const published = pages.filter(candidate => candidate.rootId === page.rootId
    && candidate.groupId === page.groupId && (candidate.page || candidate.excluded === false)
    && round.some(task => task.taskId === candidate.taskId));
  const updated = published.some(candidate => candidate.version > page.version);
  const reply = messages.findLast(message => message.role === 'assistant' && !message.recalledAt
    && round.some(task => task.taskId === message.taskId));
  const failed = round.find(task => task.status === 'failed');
  const working = round.find(task => task.status === 'running' || task.status === 'queued');
  const stopped = round.find(task => task.status === 'cancelled');
  const author = round.find(task => task.taskId === reply?.taskId) ?? failed ?? working ?? parent;
  let status: string | undefined;
  if (failed) {
    const saved = published.length > 0 ? '文档已保存，回复失败。' : '回复失败。';
    status = `${saved}${friendlyTaskError(failed) ?? '请稍后重试。'}`;
  } else if (working) {
    status = recoveryStatusText(working) ?? (published.length ? '文档已保存，正在回复…' : '正在回复…');
  } else if (stopped) {
    status = published.length ? '文档已保存，回复已停止。' : '已停止，这条消息不会继续。';
  } else if (!reply) {
    status = published.length ? '文档已保存。' : '回复已完成，等待同步到聊天。';
  }
  return { user: user.content, speaker: author.botSnapshot.name, reply: reply?.content, status, updated };
}

export function PageCompanion({ feedback, page, author, groupAuthor }: {
  feedback?: CompanionFeedback; page?: Deliverable; author?: string; groupAuthor?: boolean;
}) {
  if (!feedback) {
    if (!page) return null;
    return <div className="page-companion" role="status">
      <p className="page-companion-speaker">{author ?? '当前文档'}</p>
      <p>正在阅读《{page.title}》，可以继续提问或修改。{groupAuthor && author ? `修改时请 @${author}。` : ''}</p>
    </div>;
  }
  return (
    <div className="page-companion" role="status" aria-live="polite" aria-atomic="true">
      <p className="page-companion-user"><span>你</span>{feedback.user}</p>
      <p className="page-companion-speaker">{feedback.speaker}</p>
      <div className="page-companion-reply" tabIndex={0} aria-label="最近的文档回复">
        {feedback.status && <p>{feedback.status}</p>}
        {feedback.updated && <p>文档已更新</p>}
        {feedback.reply && <p>{feedback.reply}</p>}
      </div>
    </div>
  );
}

/** A group's conversation (群聊方向 A): you, the host and the @-mentioned members, each reply under its own name. */
export function GroupConversation(props: GroupConversationProps) {
  const {
    listing,
    tick,
    onChanged,
    onError,
    banner,
    strip,
    availability,
    onRequireModel,
    returnFocusTick,
    computerLocal,
    onDecideCommand,
    onStopCommand,
    focus,
    onFocused,
  } = props;
  const groupId = listing.group.groupId;
  const visitActive = useRef(true);
  const visitSequence = useRef(0);
  const readsAsked = useRef(0);
  const readsShown = useRef(0);
  useEffect(() => {
    visitActive.current = true;
    return () => {
      visitActive.current = false;
      visitSequence.current += 1;
      // Leave a sequence gap so a StrictMode setup cannot revive the previous setup's failed read.
      readsShown.current = ++readsAsked.current;
    };
  }, [groupId]);
  function reportError(message: string) {
    if (visitActive.current) onError(message);
  }
  const pageDetail = props.pageDetail?.deliverable.groupId === groupId ? props.pageDetail : undefined;
  const pageOpen = Boolean(pageDetail);
  const pageDetailRef = useRef(pageDetail);
  pageDetailRef.current = pageDetail;
  const revisionTurn = useRef<PageRevisionTurn | undefined>(undefined);
  const pageCallbacks = useRef(props);
  pageCallbacks.current = props;
  useEffect(() => {
    revisionTurn.current = undefined;
  }, [pageOpen, pageDetail?.deliverable.rootId]);
  function trackRevision(task: TaskRecord, sentPage?: Deliverable) {
    if (!visitActive.current) return;
    const page = pageDetailRef.current?.deliverable;
    if (!page || page !== sentPage) return;
    revisionTurn.current = rememberPageRevision(page, task);
    pageCallbacks.current.onPageRevisionAdmitted?.(task);
  }
  const scrollBeforePage = useRef(0);
  const wasPageOpen = useRef(false);
  useLayoutEffect(() => {
    if (pageOpen && !wasPageOpen.current) scrollBeforePage.current = box.current?.scrollTop ?? 0;
    if (!pageOpen && wasPageOpen.current) {
      box.current?.scrollTo({ top: scrollBeforePage.current, behavior: 'instant' });
    }
    wasPageOpen.current = pageOpen;
  }, [pageOpen]);
  const draftKey = `dailybot.draft.group:${groupId}`;
  const [chat, setChat] = useState<GroupChatPayload>();
  const pendingKey = `dailybot.pending.group:${groupId}`;
  const [composer, setComposer] = useState<GroupDraft>(() => ({
    ...restoreGroupDraft(storedDraft(draftKey)), revision: undefined,
  }));
  const draft = composer.content;
  const replyTo = composer.quote;
  const [picker, setPicker] = useState<{ query: string; index: number }>();
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState<string>();
  const [recalling, setRecalling] = useState<string>();
  const [recallBusy, setRecallBusy] = useState(false);
  const [attachments, setAttachments] = useState<BotAttachment[]>([]);
  const [adding, setAdding] = useState(false);
  const [savingResult, setSavingResult] = useState<string>();
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const conversation = useRef<HTMLElement>(null);
  const composerArea = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (returnFocusTick) input.current?.focus();
  }, [returnFocusTick]);
  useLayoutEffect(() => {
    const dock = composerArea.current;
    if (!pageOpen || !dock) return;
    const measure = () => conversation.current?.style.setProperty('--page-dock-clearance', `${dock.offsetHeight + 34}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [pageOpen]);
  const following = useRef(true);
  const caretAt = useRef<number | undefined>(undefined);
  const load = useCallback(async () => {
    if (!visitActive.current) return;
    const request = ++readsAsked.current;
    try {
      const [value, pending] = await Promise.all([
        api<GroupChatPayload>(`/api/groups/${groupId}/chat`),
        api<{ attachments: BotAttachment[] }>(`/api/groups/${groupId}/attachments`),
      ]);
      // A newer snapshot or a different visit owns every projection, including the parent's Page callback.
      if (!visitActive.current || request <= readsShown.current) return;
      readsShown.current = request;
      setChat(value);
      setAttachments(pending.attachments);
      const page = pageDetailRef.current?.deliverable;
      const updated = page && selectPageRevision(
        page, revisionTurn.current, value.tasks, value.pages ?? [], value.delegatedTasks,
      );
      if (updated) pageCallbacks.current.onPageUpdated?.(updated);
    } catch (e) {
      if (visitActive.current && request >= readsShown.current) onError((e as Error).message);
    }
  }, [groupId, onError]);
  useEffect(() => { void load(); }, [load, tick]);
  useEffect(() => {
    if (!pageOpen && following.current && box.current) box.current.scrollTo({ top: box.current.scrollHeight, behavior: 'instant' });
  }, [chat?.messages.length, chat?.messages.at(-1)?.id, chat?.pages?.length]);
  // After a mention is inserted the caret goes right after it, before the next key press reaches the field.
  useLayoutEffect(() => {
    const field = input.current;
    if (!field || caretAt.current === undefined) return;
    field.focus();
    field.setSelectionRange(caretAt.current, caretAt.current);
    caretAt.current = undefined;
  }, [draft]);
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = `${COMPOSER_MIN_HEIGHT}px`;
    field.style.height = `${Math.min(COMPOSER_MAX_HEIGHT, Math.max(COMPOSER_MIN_HEIGHT, field.scrollHeight))}px`;
  }, [draft]);
  useEffect(() => {
    if (!chat || !focus || pageOpen) return;
    const message = document.getElementById(`task-message-${focus.taskId}-${focus.part}`);
    if (message) {
      if (isMessageVisible(message)) {
        following.current = false;
        // Not smooth: the first frames of a smooth scroll are still near the bottom, the scroll handler takes that as
        // following the latest messages again, and the next reload jumps back down past the card.
        message.scrollIntoView({ behavior: 'instant', block: 'start' });
        message.focus({ preventScroll: true });
      }
      onFocused?.();
      return;
    }
    if (box.current && isMessageVisible(box.current)) {
      reportError(OLDER_THAN_PAGE);
    }
    onFocused?.();
  }, [chat, focus, onFocused, onError, pageOpen]);
  const view = chat ?? {
    ...listing, messages: [], tasks: [], delegatedTasks: [], proposals: [], commands: [], deliverables: [], pages: [], questions: [],
    hasMore: false,
  };
  const { host, members, group } = view;
  const everyone = [...members, host];
  const open = group.status === 'active';
  const current = view.tasks.find(active);
  const answering = current
    ? view.delegatedTasks.filter(child => child.parentTaskId === current.taskId && active(child)).map(child => child.botSnapshot.name)
    : [];
  // An archived member cannot be asked; it stays in the group until it is restored or removed.
  const options = picker ? everyone.filter(bot => bot.status === 'active' && bot.name.startsWith(picker.query)) : [];
  const nextOrder = mentionOrder(composer, everyone, host.botId, GROUP_MEMBER_MAX);
  const recordOf = (taskId?: string) => taskId
    ? view.tasks.find(task => task.taskId === taskId) ?? view.delegatedTasks.find(task => task.taskId === taskId)
    : undefined;
  // A quoted message recalled here or on another device cannot be quoted any more: the draft drops the quote rather
  // than failing every send with 引用的消息已撤回.
  // A quoted reply goes with its request: a member's reply has no user message of its own, its task carries the recall.
  const quotedGone = Boolean(replyTo && (chat?.messages.some(m => m.recalledAt && m.id === replyTo.id)
    || (replyTo.taskId !== undefined && recordOf(replyTo.taskId)?.messageRecalledAt)));
  useEffect(() => {
    if (quotedGone) saveDraft({ ...composer, quote: undefined });
  }, [quotedGone]);

  function saveDraft(next: GroupDraft) {
    setComposer(next);
    try { localStorage.setItem(draftKey, JSON.stringify(next)); }
    catch { reportError('草稿未能保存到本地，请保留当前页面并检查本地存储。'); }
  }
  function setReplyTo(message?: GroupDraft['quote']) {
    saveDraft({ ...composer, quote: message });
  }
  function edit(value: string, caret: number) {
    saveDraft(editGroupDraft(composer, value, caret));
    const typing = TYPING_MENTION.exec(value.slice(0, caret));
    setPicker(typing ? { query: typing[1], index: 0 } : undefined);
  }
  function choose(bot: BotDefinition) {
    const chosen = pickGroupMember(composer, bot, input.current?.selectionStart ?? draft.length);
    saveDraft(chosen.draft);
    setPicker(undefined);
    caretAt.current = chosen.caret;
  }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    const action = composerKey(
      { key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode },
      Boolean(picker && options.length),
    );
    if (!action) return;
    event.preventDefault();
    if (action === 'send') {
      void send();
    } else if (!picker) {
      return;
    } else if (action === 'close') {
      // The app's own Escape (closing the panel) is not for this key press.
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      setPicker(undefined);
    } else if (action === 'choose') {
      choose(options[Math.min(picker.index, options.length - 1)]);
    } else {
      const step = action === 'next' ? 1 : options.length - 1;
      setPicker({ ...picker, index: (picker.index + step) % options.length });
    }
  }
  function currentVisit(visit: number) {
    return visitActive.current && visit === visitSequence.current;
  }
  function clearPending(saved: string | null) {
    if (saved !== null && localStorage.getItem(pendingKey) === saved) localStorage.removeItem(pendingKey);
  }
  function acknowledgeAdmission(task: TaskRecord, visit: number) {
    if (!currentVisit(visit)) return;
    // A confirmed admission consumed these files even when its following read is unavailable.
    readsShown.current = ++readsAsked.current;
    const consumed = new Set((task.libraryContext ?? []).filter(note => note.attachment).map(note => note.id));
    setAttachments(previous => previous.filter(file => !consumed.has(file.id)));
  }
  async function send() {
    if (!draft.trim() || sending || current || !open) return;
    const visit = visitSequence.current;
    setSending(true);
    following.current = true;
    try {
      const submittedDraft = localStorage.getItem(draftKey);
      let saved = localStorage.getItem(pendingKey);
      if (saved !== null && staleGroupSend(saved, Date.now())) {
        clearPending(saved);
        saved = null;
      }
      let message;
      let invalid: unknown;
      try {
        const attachmentIds = attachments.map(attachment => attachment.id);
        message = { ...groupMessage(composer, everyone, pageDetail?.deliverable), ...(attachmentIds.length ? { attachmentIds } : {}) };
      } catch (error) { if (!saved) throw error; invalid = error; }
      // A stored send that is not this draft is settled by asking whether it got in, never by sending it again: that
      // would admit a message the user may have rewritten since. Repeating the very same draft is the user's own retry.
      if (saved && !groupSendAttempt(message, saved, newRequestId()).current) {
        const stored = groupSendAttempt(undefined, saved, newRequestId()).payload;
        try {
          const admitted = await api<TaskRecord>(
            `/api/groups/${groupId}/messages/requests/${encodeURIComponent(stored.requestId)}`,
          );
          acknowledgeAdmission(admitted, visit);
          trackRevision(admitted, pageDetail?.deliverable);
          clearPending(saved);
          reportError('上一条消息之前已经发出；当前草稿保留着，请核对后再发送。');
          await load();
          onChanged();
          return;
        } catch (error) {
          // Only "not found" says it never got in; anything else (offline, device access) keeps it unresolved.
          if (!(error instanceof ApiError && error.status === 404)) throw error;
          if (!currentVisit(visit) || localStorage.getItem(pendingKey) !== saved) return;
          clearPending(saved);
          saved = null;
          if (!message) throw invalid;
        }
      }
      // A committed request remains reconcilable even if members or the edited draft are now invalid.
      if (!saved && message && message.mentions.filter(id => id !== host.botId).length > GROUP_MEMBER_MAX) {
        throw new Error(`一条消息最多 @ ${GROUP_MEMBER_MAX} 位助手`);
      }
      if (!saved && availability && !availability.canRun && onRequireModel) {
        onRequireModel(availability);
        return;
      }
      const attempt = groupSendAttempt(message, saved, newRequestId());
      // Persist before sending: a lost response or remount must replay the same frozen request, even after editing.
      const pending = JSON.stringify({ ...attempt.payload, savedAt: Date.now() });
      localStorage.setItem(pendingKey, pending);
      try {
        const admitted = await api<TaskRecord>(`/api/groups/${groupId}/messages`, attempt.payload);
        acknowledgeAdmission(admitted, visit);
        trackRevision(admitted, pageDetail?.deliverable);
      } catch (error) {
        if (error instanceof ApiError && neverAdmitted(error.status, error.message)) {
          clearPending(pending);
        }
        if (isModelAdmissionError(error)) {
          clearPending(pending);
          if (currentVisit(visit) && onRequireModel) onRequireModel(availabilityFromAdmissionError(error));
          return;
        }
        throw error;
      }
      clearPending(pending);
      if (attempt.current && currentVisit(visit) && localStorage.getItem(draftKey) === submittedDraft) {
        localStorage.removeItem(draftKey);
        setComposer({ content: '', mentions: [] });
      } else if (currentVisit(visit)) {
        reportError('上一条发送已确认，当前草稿已保留。请核对后再次发送这条新消息。');
      }
      await load();
      onChanged();
    } catch (e) {
      reportError(e instanceof TypeError ? '发送结果尚未确认，请保留草稿并重试；同一请求不会重复交办。' : (e as Error).message);
    } finally {
      if (visitActive.current) setSending(false);
    }
  }
  // Files for this group's next message only; the server keeps them until it is sent or they are removed.
  async function addFile(file: File) {
    if (adding) return;
    setAdding(true);
    try {
      const parsed = await readLibraryFile(file);
      const body = 'kind' in parsed ? { fileName: parsed.fileName, bytes: parsed.bytes } : parsed;
      await api(`/api/groups/${groupId}/attachments`, { requestId: newRequestId(), ...body });
      await load();
    } catch (e) {
      reportError((e as Error).message);
    } finally {
      if (visitActive.current) setAdding(false);
    }
  }
  async function removeFile(attachmentId: string) {
    try {
      await api(`/api/groups/${groupId}/attachments/${attachmentId}`, {}, 'DELETE');
      await load();
    } catch (e) {
      reportError((e as Error).message);
    }
  }
  // 保存为成果 of one reply; the saved state comes back with the group's chat.
  async function saveResult(taskId: string, saved: boolean) {
    if (savingResult) return;
    setSavingResult(taskId);
    try {
      await api(`/api/tasks/${encodeURIComponent(taskId)}/deliverable`, { saved });
      await load();
      onChanged();
    } catch (e) {
      reportError((e as Error).message);
    } finally {
      if (visitActive.current) setSavingResult(undefined);
    }
  }
  async function stop(taskId: string) {
    if (cancelling) return;
    setCancelling(taskId);
    try {
      await api(`/api/tasks/${taskId}/cancel`, {});
      await load();
      onChanged();
    } catch (e) {
      reportError((e as Error).message);
    } finally {
      if (visitActive.current) setCancelling(undefined);
    }
  }
  async function recall() {
    if (!recalling) return;
    setRecallBusy(true);
    try {
      await api(`/api/groups/${groupId}/messages/${recalling}/recall`, {});
      setRecalling(undefined);
      await load();
      onChanged();
    } catch (e) {
      reportError((e as Error).message);
    } finally {
      if (visitActive.current) setRecallBusy(false);
    }
  }
  // As in an assistant's chat: a refused card shows its error on the card (rethrown), and the group reloads either way,
  // since a card that failed on the server has changed too.
  async function decide(proposalId: string, action: 'confirm' | 'dismiss') {
    try {
      await api(`/api/proposals/${encodeURIComponent(proposalId)}/${action}`, action === 'confirm' ? { requestId: newRequestId() } : {});
    } finally {
      await load();
      onChanged();
    }
  }

  const pages = view.pages ?? [];
  const visible = groupPageMessages(view.messages, pages);
  const now = new Date();
  return (
    <section
      ref={conversation}
      className={`conversation group-conversation${pageOpen ? ' page-open' : ''}`}
      style={{ position: 'relative' }}
      aria-label={`群聊 ${group.name}`}
      // A file dropped on the conversation is the same as one chosen with +, as in an assistant's chat.
      onDragOver={event => { if (open && event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={event => {
        const file = event.dataTransfer.files[0];
        if (!file || !open) return;
        event.preventDefault();
        void addFile(file);
      }}
    >
      <div
        className="messages"
        aria-live={pageOpen ? 'off' : 'polite'}
        aria-hidden={pageOpen || undefined}
        inert={pageOpen}
        style={pageOpen ? { visibility: 'hidden' } : undefined}
        ref={box}
        onScroll={() => { if (box.current) following.current = isNearBottom(box.current); }}
      >
        {!chat && <p className="muted loading">正在加载群聊…</p>}
        {chat?.hasMore && <div className="history-notice">仅显示最近 200 条消息</div>}
        {visible.map((message, index) => {
          const record = recordOf(message.taskId);
          const day = (index === 0 || dayKey(visible[index - 1].createdAt) !== dayKey(message.createdAt)) && (
            <div className="date-divider" role="separator"><span>{dayLabel(message.createdAt, now)}</span></div>
          );
          if (message.role === 'system') {
            return <Fragment key={message.id}>{day}<p className="group-system">{message.content}</p></Fragment>;
          }
          if (message.role === 'user') {
            const children = record ? view.delegatedTasks.filter(child => child.parentTaskId === record.taskId) : [];
            const order = (record?.groupMentions ?? []).map(id => everyone.find(bot => bot.botId === id)?.name ?? '助手');
            const files = (record?.libraryContext ?? []).filter(note => note.attachment).map(note => note.title);
            return (
              <Fragment key={message.id}>
                {day}
                {message.recalledAt ? (
                  <p className="message-recalled" id={record ? `task-message-${record.taskId}-user` : undefined} tabIndex={-1}>
                    你撤回了一条消息
                  </p>
                ) : (
                  <article className="message user" id={record ? `task-message-${record.taskId}-user` : undefined} tabIndex={-1}>
                    <div className="message-label">
                      {/* Posted by confirming the host's card: the card's words, not something the user typed. */}
                      {record?.groupCardId ? CONFIRMED_CARD_SPEAKER : '你'}
                      <time dateTime={message.createdAt}>{time(message.createdAt)}</time>
                    </div>
                    <div className="message-bubble">
                      <div className="message-body">
                        {record?.quote && !record.quote.recalledAt && (
                          <div className="message-quote"><strong>引用</strong><span>{record.quote.content}</span></div>
                        )}
                        <MessageContent content={message.content}/>
                      </div>
                      <MessageActions
                        content={message.content}
                        onReply={open ? () => setReplyTo(message) : undefined}
                        onRecall={open ? () => setRecalling(message.id) : undefined}
                      />
                    </div>
                  </article>
                )}
                {files.length > 0 && !message.recalledAt && <p className="group-order">附件：{files.join('、')}</p>}
                {order.length > 1 && !message.recalledAt && <p className="group-order">按你点名的顺序：{order.join(' → ')}</p>}
                {record && view.commands
                  .filter(command => command.taskId === record.taskId || children.some(child => child.taskId === command.taskId))
                  .map(command => (
                    <CommandCard
                      key={command.id}
                      command={command}
                      botName={recordOf(command.taskId)?.botSnapshot.name ?? host.name}
                      local={computerLocal}
                      onDecide={async (id, decision) => { await onDecideCommand(id, decision); await load(); }}
                      onStop={async id => { await onStopCommand(id); await load(); }}
                    />
                  ))}
                {record && (
                  <GroupProgress
                    parent={record}
                    children={children}
                    members={members}
                    host={host}
                    cancelling={cancelling}
                    onStop={id => void stop(id)}
                  />
                )}
              </Fragment>
            );
          }
          const author = record?.botSnapshot ?? host;
          const isHost = author.botId === host.botId;
          const prior = groupReferenceNote(record?.priorDelegations);
          const closing = isHost && Boolean(record?.delegations?.length);
          const parent = record?.parentTaskId ? view.tasks.find(task => task.taskId === record.parentTaskId) : record;
          return (
            <Fragment key={message.id}>
              {day}
              <article
                className="message assistant group-message"
                id={record ? `task-message-${record.taskId}-assistant` : undefined}
                tabIndex={-1}
              >
                <Avatar bot={everyone.find(bot => bot.botId === author.botId) ?? author}/>
                <div className="group-say-body">
                  <div className="message-label group-who">
                    <strong>{author.name}</strong>
                    {isHost && <span className="group-tag">主持</span>}
                    {prior && <span>{prior}</span>}
                    {closing && <span>收尾</span>}
                    <time dateTime={message.createdAt}>{time(message.createdAt)}</time>
                  </div>
                  {parent?.messageRecalledAt && <p className="reply-to-recalled">回复的消息已撤回</p>}
                  <GroupReplyContent
                    taskFor={recordOf}
                    content={message.content} taskId={record?.taskId ?? message.taskId} pages={pages}
                    savable={Boolean(record && savable(record, parent))} busy={savingResult === record?.taskId}
                    onOpen={page => props.onOpenPage?.(page)}
                    onReply={open && !parent?.messageRecalledAt ? () => setReplyTo(message) : undefined}
                    onSave={() => { if (record) void saveResult(record.taskId, true); }}
                  />
                  {isHost && record && view.proposals.filter(p => p.taskId === record.taskId).map(p => (
                    <ProposalCard
                      key={p.proposalId}
                      proposal={p}
                      inGroup
                      onConfirm={id => decide(id, 'confirm')}
                      onDismiss={id => decide(id, 'dismiss')}
                    />
                  ))}
                  {isHost && record && view.questions.filter(q => q.taskId === record.taskId).map(q => (
                    <QuestionCard
                      key={q.questionId}
                      // An archived group is read-only: a card still waiting there can no longer be answered.
                      question={!open && q.status === 'pending' ? { ...q, status: 'expired' } : q}
                      onSettled={async () => { await load(); onChanged(); }}
                    />
                  ))}
                </div>
              </article>
            </Fragment>
          );
        })}
      </div>
      {pageDetail && props.onClosePage && props.onExportPage && (
        <PageStage detail={pageDetail} onClose={props.onClosePage} onExport={props.onExportPage} onReview={props.onReviewPage}/>
      )}
      <div ref={composerArea} className={`composer-area${pageOpen ? ' page-dock' : ''}`}>
        {pageDetail && <PageCompanion
          page={pageDetail.deliverable}
          author={everyone.find(bot => bot.botId === pageDetail.deliverable.botId)?.name}
          groupAuthor={pageDetail.deliverable.botId !== host.botId}
          feedback={pageCompanionFeedback(
            pageDetail.deliverable, `group:${groupId}`, view.tasks, view.messages, pages, view.delegatedTasks,
          )}
        />}
        {banner}
        {!open ? (
          <div className="archived-notice">这个群聊已归档，消息仍保留。</div>
        ) : (
          <div className="composer-shell">
            {current && (
              <p className="composer-hint group-busy" role="status">
                还在回复：{answering.join('、') || host.name} ·{' '}
                <button type="button" disabled={cancelling === current.taskId} onClick={() => void stop(current.taskId)}>停止这条消息</button>
              </p>
            )}
            {replyTo && (
              <ComposerQuote
                author={replyTo.role === 'user' ? '你' : recordOf(replyTo.taskId)?.botSnapshot.name ?? host.name}
                content={replyTo.content}
                onCancel={() => setReplyTo(undefined)}
              />
            )}
            {nextOrder.length > 1 && <p className="composer-hint group-next" role="status">发出后按这个顺序回复：{nextOrder.join(' → ')}</p>}
            {picker && options.length > 0 && (
              <div className="mention-picker" role="listbox" id="mention-list" aria-label="提及群里的成员">
                <p className="mention-picker-note">群里的成员 · 一次最多 {GROUP_MEMBER_MAX} 位，按点名顺序回复</p>
                {options.map((bot, index) => (
                  <button
                    type="button"
                    key={bot.botId}
                    id={`mention-${bot.botId}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === picker.index}
                    className={index === picker.index ? 'active' : undefined}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => choose(bot)}
                  >
                    <Avatar bot={bot}/>
                    <span className="menu-text">
                      <strong>{bot.name}</strong>
                      <small>{bot.botId === host.botId ? '主持 · 没有 @ 时由它回答' : bot.purpose}</small>
                    </span>
                  </button>
                ))}
              </div>
            )}
            <input
              ref={fileInput}
              className="library-file-input"
              type="file"
              accept={ACCEPTED_FILES}
              aria-label="选择要附带的文件"
              tabIndex={-1}
              aria-hidden="true"
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void addFile(file);
              }}
            />
            {adding && <p className="composer-hint" role="status">正在添加文件…</p>}
            <AttachmentChips attachments={attachments} busy={adding || sending} onDiscard={id => void removeFile(id)}/>
            {attachments.length > 0 && (
              <p className="library-context-line">这些文件只随下一条消息发给主持和被 @ 的成员，不存进资料。</p>
            )}
            <form className="composer" onSubmit={event => { event.preventDefault(); void send(); }}>
              <button
                type="button"
                className="composer-plus"
                aria-label="添加文件（只随下一条消息发送）"
                title="添加文件：PDF、Word 或文本"
                disabled={sending || adding}
                onClick={() => fileInput.current?.click()}
              >
                <Icon name="plus"/>
              </button>
              <textarea
                ref={input}
                id="chat-composer"
                aria-label="给群聊发消息"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={Boolean(picker && options.length)}
                aria-controls={picker && options.length ? 'mention-list' : undefined}
                aria-activedescendant={picker && options[picker.index] ? `mention-${options[picker.index].botId}` : undefined}
                placeholder={current ? `等${answering[0] ?? host.name}回复完再发` : `给${group.name}发消息…`}
                value={draft}
                maxLength={MESSAGE_MAX}
                disabled={sending}
                onChange={event => edit(event.target.value, event.target.selectionStart ?? event.target.value.length)}
                onKeyDown={onKey}
                onBlur={() => setPicker(undefined)}
              />
              <div className="composer-bottom">
                <button type="submit" aria-label="发送消息" disabled={sending || !draft.trim() || Boolean(current)}>
                  {sending ? <span className="send-loading">…</span> : <Icon name="arrow"/>}
                </button>
              </div>
            </form>
            {strip}
            <p className="composer-hint group-cost">{costNote(host.name)}</p>
          </div>
        )}
      </div>
      {recalling && <RecallDialog busy={recallBusy} onConfirm={() => void recall()} onCancel={() => setRecalling(undefined)}/>}
    </section>
  );
}
