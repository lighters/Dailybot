import { taskSimulation } from '../../src/contracts/page-facts';
import { APP_SOURCE_CHANGED, sameAppSource } from '../../src/contracts/app-source';
import type { RepairSource } from './app-read';
import { withDigest } from '../../src/contracts/digest';
import { SteerTaskDialog } from './SteerTask';
import { Fragment, memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CHAT_PAGE_MAX,
  canRetrySimulation,
  canSteer,
  isLiveTask,
  taskDelegations,
  type ActionProposal,
  type BotActivity,
  type BotDefinition,
  type ChatMessage,
  type MessageQuote,
  type TaskRecord,
} from '../../src/contracts/domain';
import type { PendingItem, PendingTarget } from '../../src/tasks/pending';
import type { ListedDelegation } from '../../src/tasks/delegation-report';
import type { Deliverable } from '../../src/contracts/deliverable';
import type { TaskStep } from '../../src/contracts/events.js';
import { dayKey, dayLabel } from './chat-timeline';
import { DelegationActions, DelegationCard, DelegationQueue } from './Delegation';
import { MessageActions, quoteExcerpt } from './MessageActions';
import { Icon } from './icons';
import { avatarColor } from './avatar-color';
import { startersFor } from './starters';
import { availabilityFromMode, type ModelAvailability } from './api';
import { MessageContent } from './MessageContent';
import { ModelUsageBadge } from './ModelUsage';
import { SettingsButton } from './SettingsButton';
import { WelcomeSources, WorkPreview } from './WelcomeWork';
import type { WorkTask } from './work-setup';
import {
  canSkipOnboardingView,
  CHECK_MODEL_SERVICE_LABEL,
  CONNECT_MODEL_LABEL,
  SKIP_ONBOARDING_LABEL,
  WELCOME_BODY,
  WELCOME_HEADING,
} from './onboarding';
import { ProposalCard } from './ProposalCard';
import { QuestionCard } from './QuestionCard';
import type { UserQuestion } from '../../src/contracts/questions.js';
import { TaskLibrarySnapshot } from './TaskArtifacts';
import { DigestCard } from './DigestCard';
import { PageCard } from './PageCard';
import { pointsAtDraft } from './Deliverable';
import { TaskSteps } from './TaskSteps';
import { canCheckMeeting } from '../../src/contracts/meeting-evidence';
import { MeetingEvidence } from './review-panels';
import type { Presence } from './presence';
import { CommandCard } from './CommandCard';
import type { CommandRun } from '../../src/computer/commands.js';
import type { CommandDecision } from '../../src/computer/capability.js';
import {
  TaskOutcome,
  RoutineExecution,
  scheduledExecutionLabel,
  friendlyTaskError,
  recoveryStatusText,
  taskOutcome,
  type PresentedTask,
} from './task-outcome';

export type Chat = {
  bot: BotDefinition;
  messages: ChatMessage[];
  tasks: TaskRecord[];
  delegatedTasks?: ListedDelegation[];
  pages?: Deliverable[];
  proposals?: ActionProposal[];
  questions?: UserQuestion[];
  commands?: CommandRun[];
  hasMore?: boolean;
};

export type ChatMessagesProps = {
  bot: BotDefinition;
  bots: BotDefinition[];
  activity?: Record<string, BotActivity>;
  chat: Chat;
  taskSteps: Record<string, TaskStep[]>;
  deltas: Record<string, string>;
  retryingTaskId?: string;
  /** Reference time for day labels; tests pin it. */
  now?: Date;
  /** Loads the page of messages before the ones shown, while the API can return more. */
  onShowEarlier?: () => void;
  onDraft: (value: string, source?: TaskRecord['appSource']) => void;
  onStarter?: (value: string) => void;
  /** Adds a line after what the composer already holds. */
  onAddDraft?: (value: string) => void;
  onOpenBot: (botId: string) => void;
  onOpenRoutines: () => void;
  onRetry: (taskId: string) => void;
  /** 重新发送 of a message that did not finish: the same request with its own files and quote. */
  onResend: (task: TaskRecord) => void;
  /** Asks to recall one of the user's messages; absent when this chat cannot recall (e.g. archived). */
  onRecall?: (messageId: string) => void;
  /** Sets or clears (null) the emoji on a message; absent when this chat cannot react (e.g. archived). */
  onReact?: (messageId: string, emoji: string | null) => void;
  /** Quotes a message into the composer; absent when this chat cannot reply (e.g. archived). */
  onReply?: (message: ChatMessage, digestItemIndex?: number) => void;
  onOpenModels: (resendTaskId?: string) => void;
  /** A simulated message currently being submitted for a real re-answer. */
  retryingSimulationId?: string;
  /** Host mode from /api/status; empty until it answers. */
  mode?: string;
  /** Structured availability from /api/status. */
  availability?: ModelAvailability;
  /** Whether the user dismissed the first-run onboarding card via 稍后设置. */
  onboardingSkipped?: boolean;
  onSkipOnboarding?: () => void;
  onOpenMarket?: (app?: string, options?: { task: WorkTask }) => void;
  onRepairSource?: RepairSource;
  hasDraft?: boolean;
  /** The free model is open and not connected, so connect prompts lead to its invite code. */
  offerFreeModel?: boolean;
  /** Results by task id, so a card can show its version and offer 继续修改. */
  deliverables?: Record<string, Deliverable>;
  onRevise?: (deliverable: Deliverable) => void;
  onReviewResult?: (deliverable: Deliverable) => void;
  onOpenPage?: (page: Deliverable) => void;
  onSaveResult?: (task: TaskRecord, saved: boolean) => Promise<void>;
  /** Task ids of results already saved as Library notes. */
  savedResults?: ReadonlySet<string>;
  onSaveToLibrary?: (task: TaskRecord) => void;
  /** The task being stopped right now; its button says so and is disabled meanwhile. */
  cancellingTaskId?: string;
  /** Stops a running or queued task; each task's own row in the chat carries its button. */
  onCancelTask: (taskId: string) => void;
  onNewTask?: () => void;
  onSteered?: () => Promise<void> | void;
  onContinueFinished?: (task: TaskRecord, message: ChatMessage, text: string) => boolean;
  onConfirmProposal: (proposalId: string, editedText?: string) => Promise<void>;
  onDismissProposal: (proposalId: string) => Promise<void>;
  /** A question card was answered or skipped; the chat reloads to show the follow-up. */
  onQuestionSettled?: () => Promise<void> | void;
  /** Whether this page is served to the host Mac, the only place commands can be approved or stopped. */
  computerLocal?: boolean;
  onDecideCommand?: (id: string, decision: CommandDecision) => Promise<void>;
  onStopCommand?: (id: string) => Promise<void>;
};

type CommandProps = Pick<ChatMessagesProps, 'chat' | 'bots' | 'computerLocal' | 'onDecideCommand' | 'onStopCommand'> & {
  taskId: string;
  botName: string;
};

const noCommandAction = async () => {};
const noQuestionReload = () => {};

function elsewhereNote(status: CommandRun['status'], lead: string): string {
  if (status === 'pending_approval') return `这条命令在「${lead}」的聊天里确认`;
  if (status === 'approved' || status === 'running') return `这条命令在「${lead}」的聊天里查看或停止`;
  return `这条命令在「${lead}」的聊天里`;
}

/** Command cards of a task and of the specialist tasks it handed off, oldest first, each under its own assistant's name. */
function TaskCommands({ chat, bots, taskId, botName, computerLocal, onDecideCommand, onStopCommand }: CommandProps) {
  if (!chat.commands?.length) return null;
  const children = (chat.delegatedTasks ?? []).filter(t => t.parentTaskId === taskId);
  const commands = chat.commands.filter(c => c.taskId === taskId || children.some(t => t.taskId === c.taskId));
  // A hand-off's card is decided in the chat that handed the work over (待处理 opens it there); offering it here too
  // would let two chats decide one card.
  const task = chat.tasks.find(t => t.taskId === taskId);
  if (task?.origin === 'delegation' && task.parentTaskId && !task.groupId) {
    // Only the main assistant hands work over (HandoffService.parent), so its current name is the parent chat's.
    const lead = bots.find(candidate => candidate.isMain)?.name ?? '主助手';
    return (
      <>
        {commands.map(command => (
          <p key={command.id} className="command-elsewhere-note">
            {elsewhereNote(command.status, lead)}
          </p>
        ))}
      </>
    );
  }
  return (
    <>
      {commands.map(command => (
        <CommandCard
          key={command.id}
          command={command}
          botName={children.find(t => t.taskId === command.taskId)?.botSnapshot.name ?? botName}
          local={Boolean(computerLocal)}
          onDecide={onDecideCommand ?? noCommandAction}
          onStop={onStopCommand ?? noCommandAction}
        />
      ))}
    </>
  );
}

type AvatarProps = { bot: BotDefinition; big?: boolean; presence?: Presence };

/** The Bot's mark; while it works, the ring around it says so (Design.md 在场感). */
export function Avatar({ bot, big = false, presence }: AvatarProps) {
  const className = ['avatar', big ? 'big' : '', presence ?? ''].filter(Boolean).join(' ');
  return <span
    className={className}
    data-main={bot.isMain || undefined}
    style={{ background: bot.isMain ? 'var(--accent)' : avatarColor(bot.color) }}
  >
    <Icon name="spark"/>
  </span>;
}

const SIMULATED_RESENT_NOTE = '模拟回复 · 已用真实模型重新回答';

type WelcomeProps = Pick<
  ChatMessagesProps,
  'bot' | 'onDraft' | 'onOpenModels' | 'mode' | 'availability' | 'onboardingSkipped' | 'onSkipOnboarding'
    | 'onOpenMarket' | 'hasDraft'
> & {
  showOnboardingWelcome: boolean;
};

function Welcome(props: WelcomeProps) {
  const { bot, showOnboardingWelcome, onDraft, onOpenModels, onSkipOnboarding, availability } = props;
  const sources = props.onOpenMarket && <WelcomeSources onOpen={props.onOpenMarket}/>;
  if (showOnboardingWelcome) {
    return (
      <div className="welcome welcome-onboarding">
        <Avatar bot={bot} big />
        <h1>{WELCOME_HEADING}</h1>
        <p className="welcome-onboarding-body">{WELCOME_BODY}</p>
        <div className="welcome-onboarding-actions">
          <SettingsButton className="primary" onClick={() => onOpenModels()}>
            {CONNECT_MODEL_LABEL}
          </SettingsButton>
          <SettingsButton onClick={() => onSkipOnboarding?.()}>
            {SKIP_ONBOARDING_LABEL}
          </SettingsButton>
        </div>
        <WorkPreview onPrepare={onDraft} hasDraft={!!props.hasDraft}
          onTask={props.onOpenMarket && (task => props.onOpenMarket?.(undefined, { task }))}/>
        {sources}
      </div>
    );
  }
  const unavailableReason = availability?.mode === 'unavailable'
    ? availability.reason?.trim() || '已保存的模型配置当前不可用，可先浏览或编辑草稿，发送前请检查模型服务。'
    : undefined;
  return (
    <div className="welcome">
      <Avatar bot={bot} big />
      <h1>{bot.isMain ? '今天，想推进哪件事？' : `我是 ${bot.name}`}</h1>
      <p>{bot.isMain ? '给我一份资料，或先说说你的想法。我们从这里开始。' : bot.purpose}</p>
      <div className="starter-actions">
        {startersFor(bot).map(starter => (
          <button key={starter.label} onClick={() => onDraft(starter.draft)}>
            <Icon name={starter.icon} /><span>{starter.label}</span><Icon name="forward" />
          </button>
        ))}
      </div>
      {bot.isMain && unavailableReason && (
        <section className="connect-card connect-card-unavailable" aria-labelledby="unavailable-card-title">
          <h2 id="unavailable-card-title" className="visually-hidden">模型服务暂不可用</h2>
          <p>{unavailableReason}</p>
          <SettingsButton onClick={() => onOpenModels()}>{CHECK_MODEL_SERVICE_LABEL}</SettingsButton>
        </section>
      )}
      {bot.isMain && availability?.mode === 'live' && (
        <p className="welcome-connected-note">模型已连接 · 从一件具体的事开始</p>
      )}
      {sources}
    </div>
  );
}

function RetryReplyButton({ taskId, retryingTaskId, onRetry }: { taskId: string } & Pick<ChatMessagesProps, 'retryingTaskId' | 'onRetry'>) {
  return (
    <button className="retry-reply-button" disabled={Boolean(retryingTaskId)} onClick={() => onRetry(taskId)}>
      {retryingTaskId === taskId ? '正在请求重试…' : '重试聊天回复'}
    </button>
  );
}

function RoutineReceipt({ task, onOpenRoutines }: { task: PresentedTask; onOpenRoutines: () => void }) {
  return (
    <button className="routine-receipt" onClick={onOpenRoutines}>
      <Icon name="calendar" />
      <span>
        <strong>{task.routineResult?.summary}</strong>
        <TaskOutcome task={task} />
        <small>查看计划</small>
      </span>
      <Icon name="chevron" />
    </button>
  );
}

type FailedTaskNoticeProps = { task: PresentedTask; supersededBy?: TaskRecord }
  & Pick<ChatMessagesProps, 'onDraft' | 'onResend' | 'onOpenModels'>;

// 重新发送 creates a new chat task with the same text, and a plan's next run repeats its words; once a later one
// exists the old card stops offering to send it again, so a screen holds one set of recovery buttons.
function supersededBy(chat: Chat, failed: TaskRecord): TaskRecord | undefined {
  return chat.tasks.find(t => t.taskId !== failed.taskId && t.prompt === failed.prompt && t.createdAt > failed.createdAt
    && sameAppSource(t.appSource, failed.appSource) && (!t.appSource || !t.resendOf || t.resendOf === failed.taskId));
}

// A hand-off's prompt is only its objective; the memo it carried is in the message its assistant was handed (#66),
// so sending it again repeats that message.
function resendable(task: PresentedTask, message: ChatMessage): PresentedTask {
  return task.origin === 'delegation' ? { ...task, prompt: message.content } : task;
}

// A failed chat task has no reply message, so without this card the failure is only visible in the work log.
function FailedTaskNotice({ task, supersededBy: later, onDraft, onResend, onOpenModels }: FailedTaskNoticeProps) {
  // Only a chat message was sent again by the user; a plan's next run came on its own.
  if (later) {
    return <p className="task-stopped-note">{later.origin === 'routine' ? '这次没有完成。' : '这次没有完成，已重新发送。'}</p>;
  }
  return (
    <div className="failed-task-notice" role="status">
      <p>{friendlyTaskError(task) ?? '这次回复没有完成。'}</p>
      <div className="failed-task-actions">
        {!task.steerFrom && <SettingsButton onClick={() => onResend(task)}>重新发送</SettingsButton>}
        <SettingsButton onClick={() => onDraft(task.prompt, task.appSource)}>编辑后重发</SettingsButton>
        {task.modelFailure?.kind !== 'budget' && <button className="settings-button" type="button" onClick={() => onOpenModels()}>
          检查模型连接
        </button>}
      </div>
    </div>
  );
}

// A creation or delegation that went through must not be sent again when only its confirming reply failed:
// a new task would create or hand over a second time.
function SavedOperationNotice({ task, bots, onOpenBot }: { task: PresentedTask } & Pick<ChatMessagesProps, 'bots' | 'onOpenBot'>) {
  const created = task.createdBotId ? bots.find(b => b.botId === task.createdBotId) : undefined;
  const reason = friendlyTaskError(task) ?? '这次回复没有完成。';
  if (task.createdBotId) {
    return (
      <div className="failed-task-notice" role="status">
        <p>{created ? `「${created.name}」已创建` : '助手已创建'}，只是确认回复没有生成。{reason}</p>
        {created && (
          <div className="failed-task-actions">
            <button className="settings-button" type="button" onClick={() => onOpenBot(created.botId)}>打开「{created.name}」的聊天</button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="failed-task-notice" role="status">
      <p>任务已交给{taskDelegations(task).map(receipt => `「${receipt.botName}」`).join('、')}，只是汇总回复没有生成。{reason}</p>
    </div>
  );
}

// Saved plans keep their own receipt and retry button on the reply message.
function sideEffectSaved(task: PresentedTask): boolean {
  return Boolean(task.createdBotId || taskDelegations(task).length);
}

function messageClass(message: ChatMessage, resultCard: boolean, record?: PresentedTask): string {
  const origin = record?.origin === 'routine' ? 'scheduled-message' : record?.origin === 'delegation' ? 'delegated-message' : '';
  return `message ${message.role} ${origin} ${resultCard ? 'with-result' : ''}`;
}

type QuotedMessageProps = { quote: MessageQuote; chat: Chat; botName: string };

/** The message a request replied to, at the top of the user's bubble; pressing it goes back to the original. */
function QuotedMessage({ quote, chat, botName }: QuotedMessageProps) {
  if (quote.recalledAt) return <p className="message-quote recalled">引用的消息已撤回</p>;
  const original = chat.messages.find(m => m.id === quote.messageId);
  const target = original?.taskId ? `task-message-${original.taskId}-${original.role}` : undefined;
  const author = quote.role === 'user' ? '你' : botName;
  const body = (
    <>
      <strong>{author}</strong>
      <span>{quoteExcerpt(quote.content)}</span>
    </>
  );
  if (!target) return <div className="message-quote">{body}</div>;
  const jump = () => {
    const element = document.getElementById(target);
    if (!element) return;
    element.scrollIntoView({ behavior: 'smooth', block: 'start' });
    element.focus({ preventScroll: true });
  };
  return (
    <button type="button" className="message-quote" aria-label={`回到 ${author} 的原消息`} onClick={jump}>{body}</button>
  );
}

function Reaction({ emoji, onRemove }: { emoji: string; onRemove?: () => void }) {
  if (!onRemove) return <span className="message-reaction">{emoji}</span>;
  return <button type="button" className="message-reaction" aria-label={`取消回应 ${emoji}`} onClick={onRemove}>{emoji}</button>;
}

function PublishedDigest({ task, message, onReply, onAddDraft }: {
  task: TaskRecord; message?: ChatMessage;
} & Pick<ChatMessagesProps, 'onReply' | 'onAddDraft'>) {
  if (!task.digest?.length || task.messageRecalledAt) return null;
  const canQuote = Boolean(message && onReply && onAddDraft);
  return (
    <>
      {(task.status === 'failed' || task.status === 'cancelled') && (
        <p className="task-stopped-note">
          {task.status === 'failed' ? '动态已保存 · 回复失败' : '动态已保存 · 已停止'}
        </p>
      )}
      <DigestCard
        items={task.digest}
        ranAt={task.routineExecution?.scheduledAt ?? task.createdAt}
        planName={task.routineExecution?.routineName}
        preferenceAt={task.routineExecution?.promptUpdatedAt}
        onDiscuss={canQuote ? (item, index) => {
          if (message) onReply?.(message, index);
          onAddDraft?.(`关于「${item.title}」：`);
        } : undefined}
        onLessLike={canQuote && task.origin === 'routine' ? (item, index) => {
          if (message) onReply?.(message, index);
          onAddDraft?.(`以后动态里少一点「${item.topic}」这类内容`);
        } : undefined}
      />
    </>
  );
}

const messageClock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' });

function tasksById<T extends TaskRecord>(tasks: T[] = []) {
  const index = new Map<string, T>();
  // Keep the first match, including its hand-off restrictions, as in the original task lookups.
  for (const task of tasks) if (!index.has(task.taskId)) index.set(task.taskId, task);
  return index;
}

/** Project one conversation snapshot, shared by all its messages and unchanged while typing or receiving steps. */
function prepareChat(chat: Chat, deliverables: ChatMessagesProps['deliverables'], now: Date) {
  const tasks = tasksById(chat.tasks);
  const delegated = tasksById(chat.delegatedTasks);
  const taskForPage = (id: string) => tasks.get(id) ?? delegated.get(id);
  const replies = new Map<string, ChatMessage>();
  const visible = [];
  let previousDay: string | undefined;
  for (const message of chat.messages) {
    if (message.role === 'system') continue;
    if (message.role === 'assistant' && message.taskId !== undefined && !replies.has(message.taskId)) {
      replies.set(message.taskId, message);
    }
    const day = dayKey(message.createdAt);
    const time = messageClock.format(new Date(message.createdAt));
    visible.push({ message, time, divider: day !== previousDay ? dayLabel(message.createdAt, now) : undefined });
    previousDay = day;
  }
  const lastUserTaskId = chat.messages.findLast(item => item.role === 'user' && !item.recalledAt)?.taskId;

  // The bot index includes older and unrelated results. Explicit chat pages also include saved work without a reply.
  const pages = new Map<string, Deliverable>();
  const fromIndex = Object.values(deliverables ?? {}).filter(page => taskForPage(page.taskId));
  for (const page of [...fromIndex, ...(chat.pages ?? [])]) {
    if (page.groupId) continue;
    const task = tasks.get(page.taskId);
    if (task?.origin === 'delegation' && task.parentTaskId && !task.groupId) continue;
    if (page.page || page.excluded === false) pages.set(page.id, page);
  }
  const pagesByTask = new Map<string, Deliverable[]>();
  const latestByRoot = new Map<string, Deliverable>();
  for (const page of pages.values()) {
    const own = pagesByTask.get(page.taskId);
    if (own) own.push(page);
    else pagesByTask.set(page.taskId, [page]);
    const latest = latestByRoot.get(page.rootId);
    if (!latest || page.version > latest.version) latestByRoot.set(page.rootId, page);
  }
  return { tasks, delegated, taskForPage, replies, visible, lastUserTaskId, pagesByTask, latestByRoot };
}

type ChatIndex = ReturnType<typeof prepareChat>;

function TaskPages({ index, taskId, onOpenPage, onReviewResult }: Pick<ChatMessagesProps, 'onOpenPage' | 'onReviewResult'> & {
  index: ChatIndex; taskId: string;
}) {
  return <>{index.pagesByTask.get(taskId)?.map(page => {
    const candidate = index.latestByRoot.get(page.rootId);
    const latest = candidate && candidate.version > page.version ? candidate : page;
    return <PageCard
      key={page.id}
      page={latest}
      task={index.taskForPage(latest.taskId)}
      preview={page.page?.content ?? index.taskForPage(taskId)?.response ?? index.replies.get(taskId)?.content ?? ''}
      updated={latest.id !== page.id}
      onOpen={onOpenPage ?? onReviewResult ?? (() => {})}
    />;
  })}</>;
}

function SaveReply({ task, onSave }: {
  task: TaskRecord; onSave: (task: TaskRecord, saved: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onSave(task, true);
    } catch {
      setError('没能保存成果，请重试。');
    } finally {
      setBusy(false);
    }
  }
  return <div className="result-save-action">
    <button type="button" disabled={busy} onClick={() => void save()}>{busy ? '正在保存…' : '保存为成果'}</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}

// App recreates event handlers as the draft changes. Buttons keep their identity but must always call the
// handler from the latest committed render. Losing a capability still removes its button immediately.
type ChatAction = (...args: never[]) => unknown;
function useChatAction<F extends ChatAction>(action: F): F;
function useChatAction<F extends ChatAction>(action?: F): F | undefined;
function useChatAction(action?: ChatAction) {
  const latest = useRef(action);
  useLayoutEffect(() => { latest.current = action; }, [action]);
  const invoke = useCallback((...args: never[]) => latest.current?.(...args), []);
  return action && invoke;
}

function useHistoryProps(props: ChatMessagesProps, index: ChatIndex) {
  const { chat, bot, bots, mode, computerLocal, retryingTaskId, retryingSimulationId } = props;
  return {
    index, chat, bot, bots, mode, computerLocal, retryingTaskId, retryingSimulationId,
    activity: props.activity,
    cancellingTaskId: props.cancellingTaskId,
    onCancelTask: useChatAction(props.onCancelTask),
    onReact: useChatAction(props.onReact),
    onReply: useChatAction(props.onReply),
    onRecall: useChatAction(props.onRecall),
    onDraft: useChatAction(props.onDraft),
    onRepairSource: useChatAction(props.onRepairSource),
    onAddDraft: useChatAction(props.onAddDraft),
    onOpenModels: useChatAction(props.onOpenModels),
    onOpenBot: useChatAction(props.onOpenBot),
    onOpenRoutines: useChatAction(props.onOpenRoutines),
    onRetry: useChatAction(props.onRetry),
    onResend: useChatAction(props.onResend),
    onSaveResult: useChatAction(props.onSaveResult),
    onOpenPage: useChatAction(props.onOpenPage),
    onReviewResult: useChatAction(props.onReviewResult),
    onConfirmProposal: useChatAction(props.onConfirmProposal),
    onDismissProposal: useChatAction(props.onDismissProposal),
    onQuestionSettled: useChatAction(props.onQuestionSettled),
    onDecideCommand: useChatAction(props.onDecideCommand),
    onStopCommand: useChatAction(props.onStopCommand),
  };
}

type HistoryProps = ReturnType<typeof useHistoryProps>;

const MessageHistory = memo(function MessageHistory({ taskSteps, ...props }: HistoryProps & Pick<ChatMessagesProps, 'taskSteps'>) {
  return props.index.visible.map(({ message, time, divider }) => (
    <Fragment key={message.id}>
      {divider && <div className="date-divider" role="separator"><span>{divider}</span></div>}
      <MessageItem
        {...props}
        message={message}
        time={time}
        steps={message.taskId && (message.role === 'assistant' || !props.index.replies.has(message.taskId))
          ? taskSteps[message.taskId] : undefined}
      />
    </Fragment>
  ));
});

const MessageItem = memo(function MessageItem(props: HistoryProps & { message: ChatMessage; time: string; steps?: TaskStep[] }) {
  const { message, chat, bot, bots, index, onReact, onReply } = props;
  const record = message.taskId === undefined ? undefined : index.tasks.get(message.taskId);
  const creation = record?.createdBotId;
  const scheduledLabel = record && scheduledExecutionLabel(record);
  const userLabel = record?.origin === 'delegation' ? '来自主助手的任务' : scheduledLabel || '你';
  const userName = record?.steerFrom ? `你 · 第 ${record.revision} 版 · 只读` : userLabel;
  const author = message.role === 'user' ? userName : bot.name;
  const isFailedReply = record && taskOutcome(record).reply === 'failed' && /model_error/i.test(message.content);
  const displayContent = isFailedReply ? friendlyTaskError(record) ?? '聊天回复未完成。' : message.content;
  const isAssistantTask = message.role === 'assistant' && record;
  const isUserTask = message.role === 'user' && record;
  const simulatedRetry = record?.simulationRetryTaskId
    ? index.tasks.get(record.simulationRetryTaskId)
    : undefined;
  const isSimulatedResent = Boolean(simulatedRetry?.status === 'succeeded' && isLiveTask(simulatedRetry));
  const simulationPending = simulatedRetry?.status === 'queued' || simulatedRetry?.status === 'running';
  if (message.recalledAt) {
    return (
      <p className="message-recalled" id={record ? `task-message-${record.taskId}-user` : undefined} tabIndex={-1}>
        你撤回了一条消息
      </p>
    );
  }
  // Only what the user typed in this chat; scheduled and delegated messages were not sent by them.
  const recallable = message.role === 'user' && (record?.origin ?? 'chat') === 'chat' && props.onRecall;
  const pages = (record && index.pagesByTask.get(record.taskId)) ?? [];
  const resultCard = Boolean(isAssistantTask && pages.length);
  const isSimulatedReply = Boolean(isAssistantTask && canRetrySimulation(record) && (!resultCard || taskSimulation(record) === true));
  const duplicatesPage = resultCard && pages.some(page => !page.page || page.page.content === message.content);
  // The reply to a recalled request left the model's history with it, so it cannot be quoted back in.
  const quotable = onReply && !(isAssistantTask && record.messageRecalledAt);
  // The toolbar sits beside an ordinary bubble; a result card is a document, so its toolbar follows the card.
  const actions = message.role !== 'system' && displayContent.trim() ? (
    <MessageActions
      content={isAssistantTask && !record.messageRecalledAt ? withDigest(displayContent, record.digest) : displayContent}
      reaction={message.reaction}
      onReact={onReact ? emoji => onReact(message.id, emoji) : undefined}
      onReply={quotable ? () => onReply(message) : undefined}
      onRecall={recallable ? () => props.onRecall?.(message.id) : undefined}
    />
  ) : null;
  const reaction = message.reaction ? (
    <Reaction emoji={message.reaction} onRemove={onReact ? () => onReact(message.id, null) : undefined} />
  ) : null;

  return (
    <article
      className={messageClass(message, resultCard, record)}
      id={record ? `task-message-${record.taskId}-${message.role}` : undefined}
      tabIndex={-1}
    >
      <div className="message-label">
        {author}
        {isSimulatedReply && !isSimulatedResent && <span className="message-simulated-badge">模拟回复</span>}
        <time dateTime={message.createdAt}>{props.time}</time>
      </div>
      {isUserTask && record.appSource && !record.messageRecalledAt && (
        <p className="message-app-source">
          <Icon name="link"/>仅限读取 · <bdi>{record.appSourceReceipt
            ? `${record.appSourceReceipt.service} · ${record.appSourceReceipt.title}` : record.appSource.resource}</bdi>
        </p>
      )}
      {isUserTask && scheduledLabel && (
        <div className="scheduled-chat-context">
          <RoutineExecution task={record} showLabel={false} />
          <TaskOutcome task={record} />
        </div>
      )}
      {isAssistantTask && (
        <>
          <TaskSteps steps={props.steps} task={record} onRepair={props.onRepairSource} />
          <TaskCommands {...props} taskId={record.taskId} botName={bot.name} />
        </>
      )}
      {isAssistantTask && record.messageRecalledAt && <p className="reply-to-recalled">回复的消息已撤回</p>}
      {!duplicatesPage && <div className="message-bubble">
        <div className="message-body">
          {isUserTask && record.quote && <QuotedMessage quote={record.quote} chat={chat} botName={bot.name} />}
          <MessageContent content={displayContent} trailing={resultCard && pages[0] && props.onOpenPage ? (
            <button className="inline-page" onClick={() => props.onOpenPage?.(pages[0])}>{pages[0].title}</button>
          ) : undefined} />
        </div>
        {!resultCard && actions}
        {!resultCard && reaction}
      </div>}
      {/* Discussing an item, or asking for less of it, quotes this reply and adds a line to what is already typed;
          nothing is sent. Only a plan run has a plan to ask for less of. An assistant that is no longer active keeps its
          past issues, without the buttons. */}
      {isAssistantTask && (
        <PublishedDigest task={record} message={message} onReply={props.onReply} onAddDraft={props.onAddDraft} />
      )}
      {resultCard && record && <TaskPages {...props} taskId={record.taskId} />}
      {isAssistantTask && canCheckMeeting(record, pages[0]?.page?.content ?? record.response) &&
        <MeetingEvidence taskId={record.taskId} botId={record.botId} online={!!record.appSource} />}
      {isAssistantTask && !resultCard && props.onSaveResult && record.status === 'succeeded'
        && !record.routineResult && !record.questionId && !record.messageRecalledAt
        && record.origin !== 'summary' && record.origin !== 'delegation'
        && !pointsAtDraft(chat.proposals, record.taskId) && (
          <SaveReply task={record} onSave={props.onSaveResult} />
        )}
      {resultCard && reaction}
      {resultCard && actions}
      {/* The reply introduces its cards ("请在卡片里确认"), so they follow it. */}
      {isAssistantTask &&
        chat.proposals
          ?.filter(p => p.taskId === record.taskId)
          .map(p => (
            <ProposalCard
              key={p.proposalId}
              proposal={p}
              onConfirm={props.onConfirmProposal}
              onDismiss={props.onDismissProposal}
              onOpenBot={props.onOpenBot}
            />
          ))}
      {isAssistantTask &&
        chat.questions
          ?.filter(q => q.taskId === record.taskId)
          .map(q => (
            <QuestionCard key={q.questionId} question={q} onSettled={props.onQuestionSettled ?? noQuestionReload} />
          ))}
      {isUserTask && record.appSource && !record.messageRecalledAt && !index.replies.has(record.taskId)
        && (record.status === 'failed' || record.status === 'cancelled')
        && (record.error === APP_SOURCE_CHANGED || props.steps?.some(step => step.appRead)) &&
          <TaskSteps steps={props.steps} task={record} onRepair={props.onRepairSource} />}
      {isUserTask && record.status === 'failed' && !record.routineResult && !index.replies.has(record.taskId)
        && !pages.length && (
        sideEffectSaved(record)
          ? <SavedOperationNotice task={record} bots={bots} onOpenBot={props.onOpenBot} />
          : (
            <FailedTaskNotice
              task={resendable(record, message)}
              supersededBy={supersededBy(chat, resendable(record, message))}
              onDraft={props.onDraft}
              onResend={props.onResend}
              onOpenModels={props.onOpenModels}
            />
          )
      )}
      {isUserTask && record.status === 'cancelled' && !index.replies.has(record.taskId) && (
        <p className="task-stopped-note">{record.supersededBy
          ? record.cancellationPending ? '新版要求已收到，正在停止原任务。' : '新版要求已收到，原任务已停止。'
          : '已停止，这项任务不会继续执行。'}</p>
      )}
      {isUserTask && (
        <>
          <TaskLibrarySnapshot task={record} />
          {taskDelegations(record).map((receipt, position, receipts) => (
            <DelegationCard
              key={receipt.childTaskId}
              task={record}
              receipt={receipt}
              last={position === receipts.length - 1}
              child={index.delegated.get(receipt.childTaskId)}
              current={props.activity?.[receipt.botId]?.current}
              cancellingTaskId={props.cancellingTaskId}
              onCancelTask={props.onCancelTask}
              color={props.bots.find(candidate => candidate.botId === receipt.botId)?.color}
              onOpenBot={props.onOpenBot}
            />
          ))}
          <DelegationQueue task={record} delegated={chat.delegatedTasks ?? []} />
          <DelegationActions task={record} cancellingTaskId={props.cancellingTaskId} onCancelTask={props.onCancelTask} />
        </>
      )}
      {message.role === 'assistant' && creation && (
        <button className="created-bot-link" onClick={() => props.onOpenBot(creation)}>
          打开「{bots.find(b => b.botId === creation)?.name ?? '新助手'}」的聊天 <Icon name="arrow" />
        </button>
      )}
      {isAssistantTask && record.routineResult && !record.replyRetryOf && (
        <div className="routine-receipt-group">
          <RoutineReceipt task={record} onOpenRoutines={props.onOpenRoutines} />
          {taskOutcome(record).canRetry && (
            <RetryReplyButton taskId={record.taskId} retryingTaskId={props.retryingTaskId} onRetry={props.onRetry} />
          )}
        </div>
      )}
      {/* Which model answered is a footnote, not part of the reply (issue #4 client feedback). */}
      {isAssistantTask && <ModelUsageBadge usage={record.modelUsage} />}
      {/* Historical simulated reply may only retry explicitly when host is already live; connecting never auto-resends. */}
      {isAssistantTask && isSimulatedReply && !simulatedRetry && record.taskId === index.lastUserTaskId && bot.status === 'active' && (
        <div className="simulated-reply-actions">
          {props.mode === 'live' ? (
            <button
              type="button"
              className="primary simulated-connect-button"
              disabled={Boolean(props.retryingSimulationId)}
              onClick={() => props.onOpenModels(record.taskId)}
            >
              {props.retryingSimulationId === record.taskId ? '正在提交真实回复…' : '用真实模型重新回答'}
            </button>
          ) : (
            <button
              type="button"
              className="primary simulated-connect-button"
              onClick={() => props.onOpenModels()}
            >
              {CONNECT_MODEL_LABEL}
            </button>
          )}
        </div>
      )}
      {isAssistantTask && isSimulatedReply && simulationPending && (
        <p className="simulated-resent-note" role="status">正在用真实模型重新回答…</p>
      )}
      {isAssistantTask && isSimulatedReply && simulatedRetry && !simulationPending && !isSimulatedResent && (
        <div className="failed-task-notice" role="status">
          <p>真实回复未完成。{friendlyTaskError(simulatedRetry)}</p>
          <button type="button" onClick={() => props.onDraft(record.prompt, record.appSource)}>编辑后重发</button>
        </div>
      )}
      {isAssistantTask && isSimulatedReply && isSimulatedResent && (
        <p className="simulated-resent-note">{SIMULATED_RESENT_NOTE}</p>
      )}
    </article>
  );
});

type RunningTaskProps = Pick<
  ChatMessagesProps,
  'chat' | 'bots' | 'computerLocal' | 'onDecideCommand' | 'onStopCommand' | 'cancellingTaskId' | 'onCancelTask' | 'onNewTask'
> & {
  onSteer: (task: TaskRecord) => void;
  task: TaskRecord;
  bot: BotDefinition;
  steps?: TaskStep[];
  partialText?: string;
};

/** A task still going: its status row with its own stop button, then its steps, command cards and streamed text. */
function RunningTask({
  task, bot, steps, partialText, cancellingTaskId, onCancelTask, onSteer, onNewTask, ...commandProps
}: RunningTaskProps) {
  const cancelling = cancellingTaskId === task.taskId || Boolean(task.cancellationPending);
  const chatTask = (task.origin ?? 'chat') === 'chat' && !task.parentTaskId && !task.groupId && bot.status === 'active';
  const status = task.waitingForStop ? '已收到修改，正在停止原任务' : task.status === 'queued' ? '等待开始' : '正在处理';
  return (
    <div className="running-task-card">
      <div className="running-task-head">
        <span role="status">
          {recoveryStatusText(task) ?? status}
        </span>
        {chatTask && !task.messageRecalledAt && <span className="running-subject">{task.prompt}</span>}
        <button
          type="button"
          className="inline-cancel-button"
          aria-label="停止这项任务"
          disabled={cancelling}
          onClick={() => onCancelTask(task.taskId)}
        >
          {cancelling ? '正在停止…' : '停止'}
        </button>
      </div>
      {chatTask && !cancelling && !task.waitingForStop && <div className="running-task-actions">
        {canSteer(task) && <SettingsButton onClick={() => onSteer(task)}>改这次</SettingsButton>}
        <SettingsButton onClick={onNewTask}>另开一件</SettingsButton>
        <p className="running-task-note">新消息会另开任务，可能先完成。</p>
      </div>}
      <ModelUsageBadge usage={task.modelUsage} />
      <TaskSteps steps={steps} task={task} />
      <TaskCommands {...commandProps} taskId={task.taskId} botName={bot.name} />
      {partialText && !recoveryStatusText(task) && (
        <article className="message assistant streaming-message">
          <div className="message-label">
            {bot.name}
            <span className="streaming-indicator">回复中…</span>
          </div>
          <div className="message-body">
            <MessageContent content={partialText} />
          </div>
        </article>
      )}
    </div>
  );
}

export function ChatMessages(props: ChatMessagesProps) {
  const { chat, bot } = props;
  const [target, setTarget] = useState<Pick<TaskRecord, 'botId' | 'taskId' | 'revision'>>();
  // Relative dividers only change at the Shanghai day boundary.
  const now = props.now ?? new Date();
  const today = dayKey(now.toISOString());
  const index = useMemo(() => prepareChat(chat, props.deliverables, now), [chat, props.deliverables, today]);
  const history = useHistoryProps(props, index);
  const tasks = chat.tasks as PresentedTask[];
  const orphanReceipts = tasks.filter(t => t.routineResult && !t.replyRetryOf && !index.replies.has(t.taskId));
  const orphanDigests = tasks.filter(task => task.digest?.length && !task.messageRecalledAt
    && (task.status === 'failed' || task.status === 'cancelled') && !index.replies.has(task.taskId));
  const running = chat.tasks.filter(t => ['queued', 'running'].includes(t.status));
  const editing = target?.botId === bot.botId ? index.tasks.get(target.taskId) : undefined;
  const reply = editing && index.replies.get(editing.taskId);
  const continueFinished = props.onContinueFinished;
  const followUp = continueFinished && editing?.status === 'succeeded' && editing.revision === target?.revision
    && !editing.messageRecalledAt && !editing.supersededBy && !editing.actionStarted && !editing.responseTruncated
    && !editing.questionId && !editing.proposalIds?.length && reply && !reply.recalledAt
    ? (text: string) => continueFinished(editing, reply, text) : undefined;
  const orphanPageTasks = [...index.pagesByTask.keys()].filter(id => !index.replies.has(id));
  const userMessageCount = chat.messages.filter(m => m.role === 'user').length;
  const effectiveAvailability = availabilityFromMode(props.mode ?? '', props.availability);
  const showOnboardingWelcome = canSkipOnboardingView({
    isMain: bot.isMain,
    userMessageCount,
    availability: effectiveAvailability,
    skipped: Boolean(props.onboardingSkipped),
    hasRunningTask: running.length > 0,
  });

  return (
    <>
      {chat.hasMore && (props.onShowEarlier && chat.messages.length < CHAT_PAGE_MAX ? (
        <div className="history-notice">
          已显示最近 {chat.messages.length} 条 · <button type="button" className="history-more" onClick={props.onShowEarlier}>显示更早的消息</button>
        </div>
      ) : <div className="history-notice">仅显示最近 {chat.messages.length} 条消息</div>)}
      {userMessageCount === 0 && (
        <Welcome
          bot={bot}
          showOnboardingWelcome={showOnboardingWelcome}
          onDraft={props.onStarter ?? props.onDraft}
          onOpenMarket={props.onOpenMarket}
          hasDraft={props.hasDraft}
          onOpenModels={props.onOpenModels}
          onSkipOnboarding={props.onSkipOnboarding}
          availability={effectiveAvailability}
          onboardingSkipped={props.onboardingSkipped}
          mode={props.mode}
        />
      )}
      <MessageHistory {...history} taskSteps={props.taskSteps} />
      {orphanPageTasks.map(taskId => {
        const task = index.taskForPage(taskId);
        return <div key={taskId} className="message assistant" id={`task-message-${taskId}-assistant`} tabIndex={-1}>
          <div className="message-label">{task?.botSnapshot.name ?? bot.name}</div>
          <TaskPages {...props} index={index} taskId={taskId} />
          {task?.status === 'failed' && <p className="task-stopped-note">文档已保存 · 回复失败</p>}
          {task?.status === 'cancelled' && <p className="task-stopped-note">文档已保存 · 已停止</p>}
        </div>;
      })}
      {orphanDigests.map(task => (
        <div key={task.taskId} className="message assistant" id={`task-digest-${task.taskId}`} tabIndex={-1}>
          <div className="message-label">{bot.name}</div>
          <PublishedDigest task={task} />
        </div>
      ))}
      {orphanReceipts.map(t => (
        <div key={t.taskId} className="routine-receipt-group" id={`task-receipt-${t.taskId}`} tabIndex={-1}>
          <RoutineReceipt task={t} onOpenRoutines={props.onOpenRoutines} />
          {friendlyTaskError(t) && <p className="receipt-reply-error">{friendlyTaskError(t)}</p>}
          {taskOutcome(t).canRetry && (
            <RetryReplyButton taskId={t.taskId} retryingTaskId={props.retryingTaskId} onRetry={props.onRetry} />
          )}
        </div>
      ))}
      {running.map(t => (
        <RunningTask
          key={t.taskId}
          chat={chat}
          bots={props.bots}
          computerLocal={props.computerLocal}
          onDecideCommand={props.onDecideCommand}
          onStopCommand={props.onStopCommand}
          cancellingTaskId={props.cancellingTaskId}
          onCancelTask={props.onCancelTask}
          onNewTask={props.onNewTask}
          onSteer={({ taskId, botId, revision }) => setTarget({ taskId, botId, revision })}
          task={t}
          bot={bot}
          steps={props.taskSteps[t.taskId]}
          partialText={props.deltas[t.taskId]}
        />
      ))}
      {target && target.botId === bot.botId && <SteerTaskDialog target={target} current={editing} onFollowUp={followUp}
        onClose={() => setTarget(undefined)} onChanged={props.onSteered} />}
    </>
  );
}


export type ReturnSummary = { status: 'available'; count: number; taskId: string } | { status: 'unavailable'; count: number };

/** These are indexes to existing results/cards, never a second place to make a decision. */
export function ConversationUpdates({ botId, summary, pending, onOpen }: {
  botId: string;
  summary?: ReturnSummary;
  pending: PendingItem[];
  onOpen: (item: PendingTarget) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  if (!summary && pending.length === 0) return null;
  return <section className="conversation-updates" aria-label="新的进展">
    <div className="conversation-updates-heading">
      <span>新的进展</span>
      <button aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>{collapsed ? '展开' : '收起'}</button>
    </div>
    {!collapsed && <div className="conversation-update-chips">
      {summary?.status === 'available' && <button onClick={() => onOpen({ botId, taskId: summary.taskId })}>
        {summary.count} 份计划结果 · 查看最新
      </button>}
      {summary?.status === 'unavailable' && <span role="status">有新计划结果，摘要暂时无法读取。</span>}
      {pending.length > 0 && <button onClick={() => onOpen(pending[0])}>{pending.length} 件等你决定</button>}
    </div>}
  </section>;
}
