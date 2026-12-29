import { SettingsButton } from './SettingsButton';
import { sameAppSource, type AppSource, type AppSourceReceipt } from '../../src/contracts/app-source';
import { PlanAppSource, planSourceLabel } from './PlanAppSource';
import { IssueCheck, IssueWatchField, type WatchFields } from './IssueWatchField';
import { IssueRecovery } from './IssueRecovery';
import type { RepairSource } from './app-read';
import { issueChangeLabel, issueInDraft, issueNumber, issueSummary } from './issue-watch';
import { marketChanged } from './market-changes';
import { SettingsSwitch } from './SettingsSwitch';
import { PanelRow, PanelRowText } from './PanelRow';
import { PanelIdentityActions, PanelReadNotice } from './SidePanel';
import { newRequestId } from './request-id';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  PLAN_NAME_MAX, PLAN_PROMPT_MAX,
  type BotCapabilities, type BotDefinition, type BotMemory, type RoutineMaterials, type RoutineSource, type TaskRecord,
} from '../../src/contracts/domain';
import type { BotResponsibility } from '../../src/contracts/bot-responsibility';
import { ResponsibilitySummary } from './ResponsibilitySummary';
import { api, ApiError } from './api';
import type { Goal, RoutineGoalChoice } from '../../src/contracts/goals';
import { RoutineGoalField, routineGoalLabels, staleChoice } from './RoutineGoalField';
import { PREVIOUS_STILL_RUNNING, routineRunBusy, upcomingRuns } from '../../src/routines/schedule';
import {
  describeMailTrigger, MAIL_POLL_INTERVAL_MS, MAIL_TRIGGER_FILTER_CHARACTERS, mailFolderName, type MailTrigger,
} from '../../src/routines/mail-trigger';
import { CAPABILITY_STATE_LABELS, capabilityList, type WebSearchStatus } from './capability-view';
import { BotConnectors } from './BotConnectors';
import { BotSkills } from './BotSkills';
import { ConfirmDialog } from './ConfirmDialog';
import type { Skill } from '../../src/contracts/skills';
import { isConnectionError } from './ErrorBanner';
import { eventsTouch, subscribeProductEvents } from './events';
import { Icon } from './icons';
import { avatarColor } from './avatar-color';
import { LibraryPanel, fileKind, type LibraryEntry } from './LibraryPanel';
import { saveMemoryRevision } from './MemoryEditor';
import { MemorySection } from './MemorySection';
import { ComputerPanel, WHEN_MAC_IS_AWAY } from './ComputerStatus';
import { TaskOutcome, routineRunLabel, taskDisplayPrompt } from './task-outcome';
import { RunSource, TaskPanel } from './TaskPanel';
import { deliveryFailed, deliveryLabel, type Delivery } from './notification-view';
import { shanghaiTime } from './shanghai-time';

type Schedule =
  | { kind: 'interval'; intervalMinutes: number }
  | { kind: 'calendar'; timeZone: 'Asia/Shanghai'; weekdays: number[]; times: string[] }
  | { kind: 'once'; at: string };
type Routine = WatchFields & {
  id: string;
  revision?: number;
  schedule?: Schedule;
  scheduleLabel?: string;
  name: string;
  prompt: string;
  intervalMinutes?: number;
  paused: boolean;
  nextRunAt?: string;
  lastTaskId?: string;
  lastError?: string;
  source?: RoutineSource;
  appSource?: AppSource;
  appSourceReceipt?: AppSourceReceipt;
  inheritedAppSource?: true;
  /** Last day the plan runs (Shanghai date); past it the host pauses the plan. */
  until?: string;
  /** Remind only when a run finds a change. */
  notifyOnlyOnChange?: boolean;
  saveResults?: boolean;
  /** The skill every run follows. */
  skillId?: string;
  /** Runs when new mail arrives in this folder instead of on its schedule. */
  trigger?: MailTrigger;
  /** The host's last check of that folder. */
  mailStatus?: { checkedAt?: string; resetAt?: string; lastPollError?: string };
};
type MailDryRun = { checked: number; matches: { from: string; subject: string; date: string }[] };
type Details = {
  responsibility: BotResponsibility;
  routines: Routine[];
  library: LibraryEntry[];
  memories?: BotMemory[];
  /** Notification state of each plan run, by task id. */
  deliveries?: Record<string, Delivery>;
  computer: {
    connected: boolean;
    hostLabel: string;
    deviceLabel: string;
    persistent: boolean;
    capabilities: string[];
    accessMode?: 'paired-lan' | 'local';
    environment?: string;
  };
};
type DetailsRead = {
  botId: string;
  status: 'loading' | 'ready' | 'unavailable';
  data?: Details;
  error?: string;
};
const DETAILS_STALE = '当前显示上次读取的助手详情，可能未更新。';
function date(value?: string) {
  return value
    ? new Date(value).toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '未安排';
}

function scheduleLabel(routine: Routine) {
  if (routine.trigger) return describeMailTrigger(routine.trigger);
  if (routine.scheduleLabel) return routine.scheduleLabel;
  const s = routine.schedule;
  if (!s || s.kind === 'interval') return `每 ${s?.intervalMinutes ?? routine.intervalMinutes ?? 1440} 分钟`;
  if (s.kind === 'once') return `一次性 · ${date(s.at)}`;
  const days = ['日', '一', '二', '三', '四', '五', '六'];
  const cadence =
    s.weekdays.length === 7 ? '每天' : s.weekdays.join(',') === '1,2,3,4,5' ? '工作日' : `每周${s.weekdays.map(d => days[d]).join('、')}`;
  return `${cadence} · ${s.times.join('、')} · 上海时间`;
}

// The host's own wording for a plan paused at its end date (src/bots/workspace.ts).
const ROUTINE_ENDED_PREFIX = '已到截止日期';
const PREVIEW_RUNS = 3;
const RUN_HISTORY = 10;

/** A plan can now follow another Issue in the same repository. Only the run knows what triggered it. */
function runTrigger(task?: TaskRecord) {
  const run = task?.routineExecution;
  if (run?.manual) return '手动运行';
  if (run?.issueChange && !task?.messageRecalledAt) return `定时 · ${issueChangeLabel(run.issueChange)}`;
}

/**
 * A plan's earlier runs in the loaded chat, newest first: when, scheduled or by hand, how it went (R2-10). The latest
 * run is the one the 最近运行 box above already opens, so it is left out here.
 */
export function RoutineRuns({ routineId, latestTaskId, tasks, current, onOpenTask }: {
  routineId: string;
  latestTaskId?: string;
  tasks: TaskRecord[];
  current?: AppSource;
  onOpenTask?: (id: string) => void;
}) {
  const runs = tasks
    .filter(task => task.routineExecution?.routineId === routineId && task.taskId !== latestTaskId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, RUN_HISTORY);
  if (!runs.length) return null;
  return (
    <details className="routine-runs">
      <summary>更早的运行（最近 {runs.length} 次）</summary>
      <ul>
        {runs.map(task => (
          <li key={task.taskId}>
            <span>{upcomingTime(task.routineExecution?.scheduledAt ?? task.createdAt)}</span>
            <span className="run-trigger">{runTrigger(task) ?? '定时'}</span>
            <TaskOutcome task={task} />
            <button disabled={!onOpenTask} onClick={() => onOpenTask?.(task.taskId)}>查看</button>
            <RunSource task={task} current={current} />
          </li>
        ))}
      </ul>
    </details>
  );
}
const RUN_NOW_HINT = '按已保存的设置马上做一次，结果发回聊天；不改变下次运行时间';
const DRY_RUN_HINT = '用文件夹里最近 20 封邮件看看哪些会触发；不运行、不调用模型';
const MAIL_TRIGGER_NOTE =
  `每 ${MAIL_POLL_INTERVAL_MS / 60_000} 分钟检查一次新邮件；只读，不标为已读；保存前已在文件夹里的邮件不会触发；` +
  '同一次检查到的多封邮件合并成一次运行；邮件内容只当资料，不当指令。';
const NO_MAIL_FOLDER = '先在助手详情的“连接”里给这个助手授权一个邮箱文件夹';
const MAIL_FOLDERS_FAILED = '没能读取已授权的邮箱文件夹';
const DRY_RUN_UNSAVED = '条件已修改，保存后再试一下（试一下按已保存的条件判断）';
const DRY_RUN_SUFFIX = '（只是试一下，没有运行）';
function dryRunLine(result: MailDryRun): string {
  if (!result.matches.length) return `最近 ${result.checked} 封里没有会触发的邮件${DRY_RUN_SUFFIX}`;
  const subjects = result.matches.slice(0, 3).map(mail => `《${mail.subject || '（无主题）'}》`).join('、');
  const more = result.matches.length > 3 ? ' 等' : '';
  return `最近 ${result.checked} 封里有 ${result.matches.length} 封会触发：${subjects}${more}${DRY_RUN_SUFFIX}`;
}
// With the weekday: "工作日 09:00" reads clearer as 10/22周四 than as a bare date.
const upcomingTime = (iso: string) => new Date(iso).toLocaleString('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit',
});
const shanghaiMinute = (iso: string) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 16);
// Plans run on this computer's host, not in a cloud: say so where plans are listed and made (R5-07).
const ROUTINES_RUN_HERE = `计划由这台电脑上的 Dailybot 执行，结果发回这个聊天。${WHEN_MAC_IS_AWAY}`;
const MAIN_ROLE = '接收你的目标，可以把明确的子任务交给专业助手，并汇总结果。';
// Matches the handoff contract: a child task gets the goal and a Library snapshot, never the main chat.
const SPECIALIST_ROLE = '专注于自己的职责。主助手交办时，它只看到那次的目标和资料，不读你和主助手的聊天。';
/** The assistant page shows a few rows per list; the full lists open as sub-views with a back control. */
type ProfileView = 'page' | 'library' | 'capabilities' | 'skills' | 'connectors' | 'memory' | 'computer' | 'runs';
// Only the views whose content has no heading of its own get one beside the back control; the others
// (skills, connectors, memory, work log) already head themselves, and a second copy would read as noise.
const VIEW_TITLES: Partial<Record<ProfileView, string>> = { library: '资料', capabilities: '可用能力', computer: '电脑' };
const RECENT_ROWS = 3;

type RoutineEntryProps = {
  routine: Routine;
  goal?: string;
  lastTask?: TaskRecord;
  delivery?: Delivery;
  disabled: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
  /** The name of the plan's skill; null once it is archived, undefined while the list is not read. */
  skillName?: string | null;
};

const LAST_RUN_LABELS: Partial<Record<TaskRecord['status'], string>> = { succeeded: '完成', failed: '未完成', cancelled: '已停止' };

/** What the plan last said about itself, worded for its current state. */
function routineNote(r: Routine, lastError: string, runLabel: string, lastTask?: TaskRecord): string {
  if (r.issueWatch && lastError.includes('核对')) return lastError;
  // A due plan that is not paused waits for budget and then runs once for what it missed.
  if (runLabel === '等待可用预算' && r.trigger && !r.paused) return lastError;
  if (runLabel === '等待可用预算') return r.paused ? '预算暂不可用，调整预算后恢复此计划' : '今天的模型预算已用完，预算恢复后会补跑一次';
  if (lastError.startsWith(ROUTINE_ENDED_PREFIX)) return `${lastError}；修改截止日期后可以恢复`;
  // A skip explains the plan only while the run it waited for is going; a plan it paused stays explained.
  if (lastError === PREVIOUS_STILL_RUNNING && lastTask?.cancellationPending) {
    return r.paused ? '上一次运行正在停止，这次已跳过。修改时间后可以恢复。' : '上一次运行正在停止，这次已跳过。';
  }
  if (lastError === PREVIOUS_STILL_RUNNING && r.paused) return `${lastError}；修改时间后可以恢复`;
  if (lastError === PREVIOUS_STILL_RUNNING && routineRunBusy(lastTask)) return lastError;
  // A plan that paused itself says why and what to do; a running plan's failed run is in its chat.
  return r.paused ? lastError : '上次运行未完成，可在工作记录中查看';
}

export function RoutineEntry(props: RoutineEntryProps) {
  const { routine: r, lastTask, delivery, disabled, onToggle, onEdit, onDelete, skillName } = props;
  const runLabel = routineRunLabel(r, lastTask);
  const onceStarted = r.schedule?.kind === 'once' && !r.trigger && Boolean(lastTask);
  const waiting = r.mailStatus?.checkedAt ? `上次检查 ${date(r.mailStatus.checkedAt)}` : '等待第一次检查';
  const next = r.issueWatch ? '下次核对' : '下次';
  const state = runLabel || (r.paused ? '已暂停' : r.trigger ? waiting : `${next} ${date(r.nextRunAt)}`);
  // When the plan last ran and how that run ended (R5-07); a run still going is said by runLabel instead.
  // Non-breaking spaces keep "10月27日 01:46 完成" on one line in a narrow panel.
  const outcome = lastTask?.cancellationPending ? (onceStarted ? '' : '正在停止') : lastTask && LAST_RUN_LABELS[lastTask.status];
  const lastRun = lastTask && outcome
    ? `${date(lastTask.createdAt)} ${outcome}`.replace(/ /gu, '\u00a0')
    : '';
  const trigger = runTrigger(lastTask);
  const unfinished = lastTask?.status === 'failed';
  return (
    <div className="panel-row">
      <button className="panel-row-main" disabled={disabled} onClick={onEdit}>
        <span className="panel-row-title">{r.name}</span>
        <small>
          {scheduleLabel(r)} · {state}{r.until ? ` · 截止 ${r.until}` : ''}{r.notifyOnlyOnChange ? ' · 有变化才提醒' : ''}
          {r.saveResults && ' · 自动保存成果'}
        </small>
        {r.skillId && <small>{skillName ? `按技能《${skillName}》执行` : skillName === null ? '指定的技能已归档' : '按指定技能执行'}</small>}
        {r.source && <small className="routine-source">{sourceLine(r.source)}</small>}
        {r.appSource && <small className="routine-source">
          每次只读 · <bdi>{planSourceLabel(r.appSource, r.appSourceReceipt)}</bdi>
        </small>}
        {r.issueWatch && <small className="run-trigger">状态跟进 · {issueSummary(r.issueWatch, r.issueWatchStatus)}</small>}
        {props.goal && <small>关联目标 · {props.goal}</small>}
        {trigger && !lastRun && !delivery && <small className="run-trigger">本次运行 · {trigger}</small>}
        {(delivery || lastRun) && (
          <small className={unfinished || (delivery && deliveryFailed(delivery)) ? 'panel-row-warning' : undefined}>
            上次结果：{[lastRun, delivery && deliveryLabel(delivery)].filter(Boolean).join(' · ')}
            {trigger && <span className="run-trigger">{trigger}</span>}
            {lastTask && (!sameAppSource(lastTask.appSource, r.appSource) || lastTask.appSourceReceipt?.title !== r.appSourceReceipt?.title)
              && <RunSource task={lastTask} current={r.appSource} />}
          </small>
        )}
        {r.lastError && <small className="panel-row-warning">{routineNote(r, r.lastError, runLabel, lastTask)}</small>}
        {r.trigger && !r.paused && r.mailStatus?.lastPollError && (
          <small className="panel-row-warning">{r.mailStatus.lastPollError}</small>
        )}
        {r.trigger && r.mailStatus?.resetAt && (
          <small>{`文件夹在 ${date(r.mailStatus.resetAt)} 重建过，之前的邮件不会补跑`}</small>
        )}
      </button>
      <button type="button" className="routine-row-delete" disabled={disabled} aria-label={`删除计划“${r.name}”`} onClick={onDelete}>
        删除
      </button>
      {!onceStarted && (
        <SettingsSwitch
          checked={!r.paused}
          aria-label={`${r.paused ? '恢复' : '暂停'} ${r.name}`}
          disabled={disabled}
          onCheckedChange={checked => {
            if (checked === r.paused) onToggle();
          }}
        />
      )}
    </div>
  );
}

// A deleted plan is only marked deleted; the runs it made are tasks of their own and stay in the chat and 成果.
const DELETE_ROUTINE_POINTS = ['以后不会再按时运行。', '已经运行过的结果会保留，仍在聊天和成果里。'];

type DeleteRoutineDialogProps = { name: string; busy: boolean; error?: string; onConfirm: () => void; onCancel: () => void };

export function DeleteRoutineDialog({ name, ...rest }: DeleteRoutineDialogProps) {
  return (
    <ConfirmDialog title={`删除计划“${name}”？`} points={DELETE_ROUTINE_POINTS} confirmLabel="删除" busyLabel="正在删除…" {...rest}/>
  );
}

/** A result supplies an exact source. A goal supplies a reviewed assignment and no source document. */
export type RoutineDraft = {
  name: string;
  prompt: string;
  goal?: Goal;
  fromComposer?: string;
  issueWatch?: WatchFields['issueWatch'];
  appSource?: AppSource;
  appSourceReceipt?: AppSourceReceipt;
  source?: { taskId: string; title: string; createdAt: string; snapshotNotes: number; version?: number };
};
const MATERIALS_LABELS: Record<RoutineMaterials, string> = { snapshot: '固定当时的资料快照', latest: '每次读取最新资料' };
function sourceLine(source: RoutineSource) {
  return `基于成果《${source.title}》 · ${MATERIALS_LABELS[source.materials]}`;
}
type BotDetailsProps = {
  bot: BotDefinition;
  goals?: Goal[];
  onRefreshGoals?: () => void;
  tasks: TaskRecord[];
  onOpenTask?: (id: string) => void;
  onCancelTask: (id: string) => void;
  onRetryTask?: (id: string) => void;
  retryingTaskId?: string;
  routineDraft?: RoutineDraft;
  pendingIssue?: WatchFields['issueBlock'];
  onRepairSource?: RepairSource;
  draftNavigation?: { back: () => void; showPlans: () => void };
};

type PlanRequest = { name: string; prompt: string; requestId: string; goal?: RoutineGoalChoice };
type PlanSubmission = { request: PlanRequest; reviewedGoal?: Goal };

export function BotDetails(props: BotDetailsProps) {
  const webHint = useId();
  const { bot, tasks, onOpenTask, routineDraft } = props;
  const goals = (props.goals ?? []).filter(g => g.botId === bot.botId && (g.status === 'active' || g.status === 'paused'));
  const labels = routineGoalLabels(goals);
  const goalByPlan = new Map<string, string>();
  for (const goal of goals) {
    const label = `${labels.get(goal.goalId)}${goal.status === 'paused' ? '（已暂停）' : ''}`;
    for (const id of goal.routineIds ?? []) goalByPlan.set(id, label);
  }
  const [goalChoice, setGoalChoice] = useState(routineDraft?.goal);
  const draftGoal = routineDraft?.goal;
  const draftBack = draftGoal ? '返回目标' : routineDraft?.fromComposer ? '返回聊天' : '返回成果历史';
  const [unconfirmed, setUnconfirmed] = useState<PlanSubmission>();
  const [created, setCreated] = useState<Routine & { goal?: Goal }>();
  const receipt = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!created && !unconfirmed) return;
    receipt.current?.focus({ preventScroll: true });
    receipt.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [created, unconfirmed]);
  const [capabilities, setCapabilities] = useState<BotCapabilities>();
  const [webSearchStatus, setWebSearchStatus] = useState<WebSearchStatus>({ state: 'unavailable' });
  const [detailsRead, setDetailsRead] = useState<DetailsRead>({ botId: bot.botId, status: 'loading' });
  const read: DetailsRead = detailsRead.botId === bot.botId ? detailsRead : { botId: bot.botId, status: 'loading' };
  const data = read.data;
  const detailsUnavailable = read.status === 'unavailable';
  const detailsRequest = useRef(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // A draft from a chat result opens the form already filled; the parent remounts this panel for each new draft.
  const [addingRoutine, setAddingRoutine] = useState(Boolean(routineDraft));
  const [recovery, setRecovery] = useState(props.pendingIssue);
  const [routineName, setRoutineName] = useState(routineDraft?.name ?? '');
  const [prompt, setPrompt] = useState(routineDraft?.prompt ?? '');
  const [source, setSource] = useState<RoutineSource | undefined>(
    routineDraft?.source ? { taskId: routineDraft.source.taskId, title: routineDraft.source.title, materials: 'snapshot' } : undefined,
  );
  // The result's time and snapshot size are known only for the draft the form opened with, not for a saved plan.
  const [draftSource, setDraftSource] = useState(routineDraft?.source);
  const [planApp, setPlanApp] = useState(routineDraft?.appSource);
  const [watchInput, setWatchInput] = useState(routineDraft?.issueWatch?.number);
  const [checkOnSave, setCheckOnSave] = useState(true);
  const createActions = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (error && !busy) createActions.current?.scrollIntoView({ block: 'end', behavior: 'instant' });
  }, [error, busy]);
  const [selectingApp, setSelectingApp] = useState(false);
  const [interval, setIntervalMinutes] = useState(1440);
  const [editingRoutine, setEditingRoutine] = useState<Routine>();
  const [deleting, setDeleting] = useState<Routine>();
  const [deleteError, setDeleteError] = useState('');
  const [scheduleMode, setScheduleMode] = useState<'' | 'interval' | 'daily' | 'workdays' | 'weekly' | 'once' | 'mail'>(
    routineDraft?.goal || routineDraft?.fromComposer ? '' : 'daily',
  );
  const [mailbox, setMailbox] = useState('');
  const [mailTo, setMailTo] = useState('');
  const [mailFrom, setMailFrom] = useState('');
  const [mailSubject, setMailSubject] = useState('');
  // undefined until read: the folders granted to this assistant, by id with the names to show.
  const [mailFolders, setMailFolders] = useState<{ id: string; name: string }[]>();
  const [mailFoldersFailed, setMailFoldersFailed] = useState(false);
  const [mailRead, setMailRead] = useState(0);
  const [dryRun, setDryRun] = useState<string>();
  const [scheduleTime, setScheduleTime] = useState('09:00');
  const [weekdays, setWeekdays] = useState<number[]>([1]);
  const [onceAt, setOnceAt] = useState('');
  const [until, setUntil] = useState('');
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [saveResults, setSaveResults] = useState(false);
  const [planSkill, setPlanSkill] = useState('');
  // undefined until read; a failed read must not make a plan's skill look archived.
  const [skills, setSkills] = useState<Skill[]>();
  const [view, setView] = useState<ProfileView>('page');
  const loadSkills = useCallback(() => {
    api<{ skills: Skill[] }>('/api/skills').then(result => setSkills(result.skills), () => setSkills(undefined));
  }, []);
  useEffect(loadSkills, [bot.botId, loadSkills]);
  const routineIntent = useRef<{ signature: string; id: string } | undefined>(undefined);
  const currentBot = useRef(bot.botId);
  currentBot.current = bot.botId;
  const readDetails = useCallback(async () => {
    const id = bot.botId;
    if (currentBot.current !== id) return;
    const request = ++detailsRequest.current;
    setDetailsRead(previous => ({
      botId: id, status: 'loading',
      ...(previous.botId === id ? { data: previous.data, error: previous.error } : {}),
    }));
    try {
      const value = await api<Details>(`/api/bots/${id}/details`);
      if (currentBot.current === id && request === detailsRequest.current) {
        setDetailsRead({ botId: id, status: 'ready', data: value });
        return { botId: id, request };
      }
    } catch (error) {
      if (currentBot.current !== id || request !== detailsRequest.current) return;
      setDetailsRead(previous => ({
        botId: id, status: 'unavailable',
        error: error instanceof ApiError && error.status === 404 ? '找不到这个助手。' : (error as Error).message,
        ...(previous.botId === id ? { data: previous.data } : {}),
      }));
    }
  }, [bot.botId]);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    setDetailsRead({ botId: bot.botId, status: 'loading' });
    setError('');

    const refreshDetails = () => {
      void readDetails();
      api<BotCapabilities>(`/api/bots/${bot.botId}/capabilities`)
        .then(value => {
          if (active) setCapabilities(value);
        })
        .catch(() => {});
      api<{ webSearch?: WebSearchStatus & { lastOutcome?: { state: string } } }>('/api/status')
        .then(value => {
          if (active && value.webSearch) {
            const lastFailed = value.webSearch.lastOutcome?.state === 'failed';
            setWebSearchStatus({ ...value.webSearch, lastFailed });
          }
        })
        .catch(() => {});
    };

    const resetTimer = (connected: boolean) => {
      if (timer) window.clearInterval(timer);
      const intervalMs = connected ? 30000 : 1000;
      timer = window.setInterval(() => {
        if (!document.hidden) void refreshDetails();
      }, intervalMs);
    };

    void refreshDetails();
    resetTimer(false);

    const unsubscribe = subscribeProductEvents({
      onEvents(events) {
        if (!active) return;
        const touched = eventsTouch(events, { botId: bot.botId }) || eventsTouch(events, { types: ['settings.updated'] });
        if (touched) {
          void refreshDetails();
        }
      },
      onReset() {
        if (!active) return;
        void refreshDetails();
      },
      onConnection(connected) {
        if (!active) return;
        resetTimer(connected);
      },
    });

    return () => {
      active = false;
      ++detailsRequest.current;
      if (timer) window.clearInterval(timer);
      unsubscribe();
    };
  }, [bot.botId, readDetails]);
  useEffect(() => {
    void refresh();
  }, [tasks.length, tasks.map(task => `${task.taskId}:${task.cancellationPending ? 'stopping' : task.status}`).join(',')]);
  async function mutate(action: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (e) {
      if (planApp && e instanceof ApiError && e.status === 409) marketChanged('source');
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    const accepted = await readDetails();
    if (!accepted) return;
    const current = () => currentBot.current === accepted.botId && detailsRequest.current === accepted.request;
    try {
      const caps = await api<BotCapabilities>(`/api/bots/${accepted.botId}/capabilities`);
      if (current()) setCapabilities(caps);
    } catch (error) {
      if (current()) setError((error as Error).message);
    }
  }
  async function reloadDetails() {
    setBusy(true);
    try {
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  async function toggleWebCapability() {
    if (!capabilities) return;
    await mutate(async () => {
      const updated = await api<BotCapabilities>(
        `/api/bots/${bot.botId}/capabilities`,
        {
          expectedRevision: capabilities.revision,
          patch: { web: !capabilities.web },
        },
        'PATCH',
      );
      setCapabilities(updated);
    });
  }
  // Both an empty form and one opened directly from a document need the current author's grant.
  useEffect(() => {
    if (!addingRoutine || scheduleMode !== 'mail') return;
    let active = true;
    setMailFolders(undefined);
    setMailFoldersFailed(false);
    api<{ resources: string[]; titles: Record<string, string> }>(`/api/bots/${bot.botId}/connectors/imap`).then(
      grant => {
        if (active) setMailFolders(grant.resources.map(id => ({ id, name: grant.titles[id] ?? mailFolderName(id) })));
      },
      () => { if (active) setMailFoldersFailed(true); },
    );
    return () => { active = false; };
  }, [addingRoutine, scheduleMode, bot.botId, mailRead]);
  // 试一下 judges the saved conditions; with edits in the form it would answer for something else.
  function mailDraftChanged(r: Routine): boolean {
    const saved = r.trigger;
    return scheduleMode !== 'mail' || !saved || saved.mailbox !== mailbox || (saved.to ?? '') !== mailTo.trim()
      || (saved.from ?? '') !== mailFrom.trim() || (saved.subject ?? '') !== mailSubject.trim();
  }
  function mailTrigger(): MailTrigger {
    if (!mailbox) throw new Error(NO_MAIL_FOLDER);
    return {
      source: 'imap', mailbox,
      ...(mailTo.trim() ? { to: mailTo.trim() } : {}),
      ...(mailFrom.trim() ? { from: mailFrom.trim() } : {}),
      ...(mailSubject.trim() ? { subject: mailSubject.trim() } : {}),
    };
  }
  function requestId(ref: typeof routineIntent, signature: string) {
    if (ref.current?.signature !== signature) ref.current = { signature, id: newRequestId() };
    return ref.current.id;
  }
  function openRoutine(r?: Routine) {
    // Skills may have been added or archived in Settings since the panel opened.
    loadSkills();
    setError('');
    setCreated(undefined);
    setEditingRoutine(r);
    setGoalChoice(undefined);
    setAddingRoutine(true);
    setRoutineName(r?.name ?? '');
    setPrompt(r?.prompt ?? '');
    setSource(r?.source);
    setPlanApp(r?.appSource);
    setWatchInput(r?.issueWatch?.number);
    setCheckOnSave(true);
    setSelectingApp(false);
    setDraftSource(undefined);
    const schedule = r?.schedule;
    const calendarMode =
      schedule?.kind === 'calendar'
        ? schedule.weekdays.length === 7
          ? 'daily'
          : schedule.weekdays.join(',') === '1,2,3,4,5'
            ? 'workdays'
            : 'weekly'
        : undefined;
    const onceMode = schedule?.kind === 'once' ? 'once' : r ? 'interval' : 'daily';
    setScheduleMode(r?.trigger ? 'mail' : (calendarMode ?? onceMode));
    setMailbox(r?.trigger?.mailbox ?? '');
    setMailTo(r?.trigger?.to ?? '');
    setMailFrom(r?.trigger?.from ?? '');
    setMailSubject(r?.trigger?.subject ?? '');
    setDryRun(undefined);
    setIntervalMinutes(schedule?.kind === 'interval' ? schedule.intervalMinutes : (r?.intervalMinutes ?? 1440));
    setScheduleTime(schedule?.kind === 'calendar' ? schedule.times.join(', ') : '09:00');
    setWeekdays(schedule?.kind === 'calendar' ? schedule.weekdays : [1]);
    setOnceAt(schedule?.kind === 'once' ? shanghaiMinute(schedule.at) : '');
    setUntil(r?.until ?? '');
    setOnlyChanges(r?.notifyOnlyOnChange === true);
    setSaveResults(r?.saveResults === true);
    setPlanSkill(r?.skillId ?? '');
  }
  function routineSchedule(): Schedule {
    if (!scheduleMode) throw new Error('请选择执行计划');
    if (scheduleMode === 'interval') return { kind: 'interval', intervalMinutes: interval };
    if (scheduleMode === 'once') {
      if (!onceAt) throw new Error('请选择一次性执行时间');
      const previous = editingRoutine?.schedule;
      if (previous?.kind === 'once' && !editingRoutine?.trigger && onceAt === shanghaiMinute(previous.at)) return previous;
      return { kind: 'once', at: new Date(`${onceAt}:00+08:00`).toISOString() };
    }
    const times = scheduleTime.split(/[,，、\s]+/).filter(Boolean);
    if (!times.length || times.some(value => !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)))
      throw new Error('执行时间使用 HH:mm，多次执行用逗号分隔');
    const days = scheduleMode === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : scheduleMode === 'workdays' ? [1, 2, 3, 4, 5] : weekdays;
    if (!days.length) throw new Error('至少选择一周中的一天');
    return { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: days, times };
  }
  // What the form would save, as the next few run times; nothing while the schedule fields are incomplete.
  function previewRuns(): string[] {
    if (!scheduleMode || scheduleMode === 'mail') return [];
    try {
      const schedule = routineSchedule();
      const from = Date.now();
      const due = Date.parse(editingRoutine?.nextRunAt ?? '');
      const saved = editingRoutine?.schedule;
      const sameInterval = schedule.kind === 'interval' && saved?.kind === 'interval'
        && saved.intervalMinutes === schedule.intervalMinutes && !editingRoutine?.paused && due > from;
      const start = sameInterval ? due - schedule.intervalMinutes * 60_000 : from;
      return upcomingRuns(schedule, start, PREVIEW_RUNS, scheduleMode === 'once' ? undefined : until || undefined);
    } catch {
      return [];
    }
  }
  const upcoming = addingRoutine || editingRoutine ? previewRuns() : [];
  const active = bot.status === 'active';
  const running = tasks.filter(task => ['queued', 'running'].includes(task.status)).length;
  function closeRoutine() {
    setUnconfirmed(undefined);
    setAddingRoutine(false);
    setEditingRoutine(undefined);
    setError('');
  }
  function cancelRoutine() {
    if (props.draftNavigation) props.draftNavigation.back();
    else closeRoutine();
  }
  async function finishRoutine() {
    routineIntent.current = undefined;
    closeRoutine();
    setRoutineName('');
    setPrompt('');
    setSource(undefined);
    setPlanApp(undefined);
    setWatchInput(undefined);
    setSelectingApp(false);
    setDraftSource(undefined);
    setGoalChoice(undefined);
    await refresh();
  }
  async function createPlan(submission: PlanSubmission) {
    const { request, reviewedGoal } = submission;
    try {
      const saved = await api<Routine>(`/api/bots/${bot.botId}/routines`, request);
      setCreated({ ...saved, goal: reviewedGoal });
    } catch (e) {
      if (e instanceof ApiError && e.status < 500) {
        setUnconfirmed(undefined);
        if (request.goal) props.onRefreshGoals?.();
        throw e;
      }
      // The host may have committed both writes before we lost the response. Replay this exact receipt only.
      setUnconfirmed(submission);
      return;
    }
    if (request.goal) props.onRefreshGoals?.();
    await finishRoutine();
  }
  function askDelete(r: Routine) {
    setDeleteError('');
    setDeleting(r);
  }
  // A failed delete stays in the dialog with its reason, where the reader is looking.
  async function confirmDelete(r: Routine) {
    setBusy(true);
    setDeleteError('');
    try {
      await api(`/api/bots/${bot.botId}/routines/${r.id}`, { expectedRevision: r.revision ?? 1 }, 'DELETE');
    } catch (e) {
      setDeleteError((e as Error).message);
      return;
    } finally {
      setBusy(false);
    }
    setDeleting(undefined);
    if (editingRoutine?.id === r.id) closeRoutine();
    if (created?.id === r.id) setCreated(undefined);
    void refresh();
  }
  // At the body: on a phone the panel is a fixed layer under the header, and a dialog inside it could not cover it.
  const deleteDialog = deleting && createPortal(
    <DeleteRoutineDialog
      name={deleting.name}
      busy={busy}
      error={deleteError || undefined}
      onConfirm={() => void confirmDelete(deleting)}
      onCancel={() => setDeleting(undefined)}
    />,
    document.body,
  );
  const readError = read.error;
  const errorMessage = (message: string) => isConnectionError(message)
    ? '暂时无法读取助手详情，请检查宿主连接。' : message;
  const errorBox = (error || readError) && (
    <div className="details-error" role="alert">
      {error && <div>{errorMessage(error)}</div>}
      {readError && <div>{errorMessage(readError)}</div>}
      <SettingsButton busy={busy} onClick={event => {
        // On success the retry button will disappear. Keep keyboard navigation in this panel.
        if (document.activeElement === event.currentTarget) {
          event.currentTarget.closest<HTMLElement>('.side-panel')?.focus({ preventScroll: true });
        }
        void reloadDetails();
      }}>{busy ? '加载中…' : '重新加载'}</SettingsButton>
    </div>
  );
  const readNote = data && read.status !== 'ready' && <p className="details-caption" role="status">{DETAILS_STALE}</p>;
  const computerNote = !data && detailsUnavailable ? '暂时无法读取电脑状态。' : computerState(data, running);
  // Editing a plan replaces the page, as in Grok Bot: the page itself holds no forms.
  if (unconfirmed) {
    return (
      <div className="panel-form" ref={receipt} tabIndex={-1}>
        <h3>核对计划「{unconfirmed.request.name}」</h3>
        <p role="alert">还没收到添加结果。重试会沿用同一次请求，已添加的计划不会重复创建。</p>
        <div className="routine-form-actions">
          <button className="details-primary" disabled={busy} onClick={() => void mutate(() => createPlan(unconfirmed))}>
            重试添加
          </button>
          <button disabled={busy} onClick={props.draftNavigation?.showPlans ?? closeRoutine}>返回计划列表</button>
        </div>
      </div>
    );
  }
  const creationReceipt = created && (
    <>
      <div className="routine-receipt" ref={receipt} tabIndex={-1} role="status">
        <span className="plan-receipt-text">
          已添加计划「{created.name}」。
          {created.appSourceReceipt && <small>
            每次只读 · <bdi>{created.appSourceReceipt.service} · {created.appSourceReceipt.title}</bdi>
          </small>}
          {created.issueWatch && created.nextRunAt && <small>首次定时核对 · {upcomingTime(created.nextRunAt)}（上海）</small>}
          {created.goal && <>创建时关联了目标「{created.goal.title}」，每次交付「{created.goal.deliverable}」。</>}
        </span>
        {!props.draftNavigation && (
          <button type="button" aria-label="关闭添加回执" onClick={() => setCreated(undefined)}><Icon name="close" /></button>
        )}
      </div>
      {created.issueWatch && <IssueCheck key={created.id} botId={bot.botId}
        plan={data?.routines.find(item => item.id === created.id) ?? created}
        disabled={!active || busy} onChecked={() => void readDetails()} />}
    </>
  );
  if (props.draftNavigation && creationReceipt) {
    return (
      <div className="panel-form">
        {creationReceipt}
        <p className="details-caption">负责助手 · {bot.name}</p>
        <div className="routine-form-actions">
          <button type="button" className="details-primary" onClick={props.draftNavigation.back}>{draftBack}</button>
          <button type="button" onClick={props.draftNavigation.showPlans}>查看助手计划</button>
        </div>
      </div>
    );
  }
  if (recovery) {
    const plan = data?.routines.find(item => item.id === recovery.routineId);
    return <>
      <div className="panel-subhead">
        <button className="panel-round" aria-label="返回详情" onClick={() => setRecovery(undefined)}><Icon name="back"/></button>
        <strong className="panel-top-title">计划 · <bdi>{bot.name}</bdi></strong>
      </div>
      <div className="panel-form">
        {errorBox}
        {plan?.issueBlock?.id === recovery.id ?
          <IssueRecovery key={plan.revision} botId={bot.botId} plan={plan} disabled={!active || detailsUnavailable}
            onRefresh={() => void readDetails()} onRepair={props.onRepairSource}
            onEdit={editingRoutine ? undefined : () => { setRecovery(undefined); openRoutine(plan); }} />
          : data && <p className="details-caption" role="status">
            {plan && !plan.paused ? '计划已恢复。' : '这次暂停已处理或计划已变更。'}请返回详情查看最新状态。
          </p>}
      </div>
    </>;
  }
  if (addingRoutine) {
    const planInitial = editingRoutine ?? routineDraft;
    const originalReceipt = sameAppSource(planApp, planInitial?.appSource) ? planInitial?.appSourceReceipt : undefined;
    const lockedApp = Boolean(source && (editingRoutine ? editingRoutine.inheritedAppSource : routineDraft?.appSource));
    const scopeChanged = editingRoutine && !sameAppSource(planApp, editingRoutine.appSource);
    const watching = watchInput !== undefined;
    const newWatch = watching && !editingRoutine;
    const initialCheck = newWatch && checkOnSave;
    const canWatch = planApp?.connectorId === 'gitee' && scheduleMode !== 'once' && scheduleMode !== 'mail';
    const number = watching && canWatch ? issueNumber(watchInput, planApp.resource) : undefined;
    const invalidWatch = watching && !number;
    const watchChanged = editingRoutine && (invalidWatch || number !== editingRoutine.issueWatch?.number);
    const observed = data?.routines.find(item => item.id === editingRoutine?.id);
    const stalePlan = editingRoutine && data && (!observed || observed.revision !== editingRoutine.revision);
    const runBlocked = stalePlan ? (observed ? '计划已更新，请返回详情重新打开后再运行。' : '计划已删除，无法运行。')
      : scopeChanged ? '请先保存新的资料范围，再运行计划。' : watchChanged ? '请先保存跟进条件，再运行计划。' : '';
    const lastTaskId = (!stalePlan && observed?.lastTaskId) || editingRoutine?.lastTaskId;
    const lastTask = lastTaskId ? tasks.find(task => task.taskId === lastTaskId) : undefined;
    const lastTrigger = runTrigger(lastTask);
    const lastRunning = routineRunBusy(lastTask);
    return (
      <>
        <div className="panel-subhead">
          <button className="panel-round" aria-label={props.draftNavigation ? draftBack : '返回详情'} disabled={busy} onClick={cancelRoutine}>
            <Icon name="back"/>
          </button>
          <strong className="panel-top-title">{editingRoutine ? '编辑计划' : '添加计划'}</strong>
        </div>
        <div className="panel-form">
          {(!newWatch || !error || readError) && errorBox}
          {readNote}
          {editingRoutine && (
            <div className="routine-last-run">
              {!stalePlan && editingRoutine.issueBlock &&
                <SettingsButton disabled={busy} onClick={() => setRecovery(editingRoutine.issueBlock)}>检查并恢复计划</SettingsButton>}
              <span>{lastTaskId ? '最近运行' : '还没有运行过'}</span>
              {lastTrigger && <span className="run-trigger">{lastTrigger}</span>}
              {lastTask && <TaskOutcome task={lastTask} />}
              {lastTask && <RunSource task={lastTask} current={planApp} />}
              <span className="routine-last-run-actions">
                {lastTaskId && (
                  <button disabled={!onOpenTask} onClick={() => onOpenTask?.(lastTaskId)}>
                    查看运行结果
                  </button>
                )}
                {editingRoutine.trigger && (
                  <button
                    disabled={busy || mailDraftChanged(editingRoutine)}
                    title={mailDraftChanged(editingRoutine) ? DRY_RUN_UNSAVED : DRY_RUN_HINT}
                    onClick={() => void mutate(async () => {
                      setDryRun(undefined);
                      const result = await api<MailDryRun>(`/api/bots/${bot.botId}/routines/${editingRoutine.id}/dry-run`, {});
                      setDryRun(dryRunLine(result));
                    })}
                  >
                    试一下
                  </button>
                )}
                {editingRoutine.schedule?.kind !== 'once' && !editingRoutine.trigger && (
                  <button
                    disabled={!active || busy || lastRunning || selectingApp || !!runBlocked}
                    title={runBlocked || RUN_NOW_HINT}
                    onClick={() => void mutate(async () => {
                      const run = await api<TaskRecord>(`/api/bots/${bot.botId}/routines/${editingRoutine.id}/run`, {
                        requestId: newRequestId(), expectedRevision: editingRoutine.revision ?? 1,
                      });
                      setEditingRoutine(current => current && { ...current, lastTaskId: run.taskId });
                      await refresh();
                    })}
                  >
                    现在运行一次
                  </button>
                )}
              </span>
            </div>
          )}
          {runBlocked && <p className="details-caption" role="status">{runBlocked}</p>}
          {editingRoutine?.issueWatch && !runBlocked &&
            <p className="details-caption">手动运行不核对状态。要查看某条 Issue，请在任务内容中写明编号。</p>}
          {editingRoutine?.trigger && mailDraftChanged(editingRoutine) && (
            <p className="details-caption routine-dry-run">{DRY_RUN_UNSAVED}</p>
          )}
          {dryRun && <p className="details-caption routine-dry-run" role="status">{dryRun}</p>}
          {editingRoutine && (
            <RoutineRuns
              routineId={editingRoutine.id}
              latestTaskId={lastTaskId}
              tasks={tasks}
              current={planApp}
              onOpenTask={onOpenTask}
            />
          )}
            <form
              className="details-form"
              aria-busy={busy}
              onSubmit={e => {
                e.preventDefault();
                if (busy || !active || !scheduleMode || selectingApp || invalidWatch || (scheduleMode === 'mail' && planApp)) return;
                void mutate(async () => {
                  // Resending a binding requires a fresh, unrecalled source even for unrelated edits.
                  const original = editingRoutine?.source;
                  const sourceChanged = source?.taskId !== original?.taskId || source?.materials !== original?.materials
                    || source?.title !== original?.title;
                  const sourcePatch = sourceChanged ? { source: source ?? null } : {};
                  // A once-only plan has no end date; clearing the field on an edit removes the date.
                  const untilPatch = scheduleMode !== 'once' && until ? { until } : editingRoutine?.until ? { until: null } : {};
                  // A mail plan has no schedule of its own; leaving mail for a schedule clears the trigger.
                  const when = scheduleMode === 'mail'
                    ? { trigger: mailTrigger() }
                    : { schedule: routineSchedule(), ...(editingRoutine?.trigger ? { trigger: null } : {}) };
                  const body = {
                    name: routineName, prompt, ...when, ...sourcePatch, ...untilPatch,
                    ...(planApp ? { appSource: planApp } : editingRoutine?.appSource ? { appSource: null } : {}),
                    ...(number ? { issueWatch: { number } } : editingRoutine?.issueWatch ? { issueWatch: null } : {}),
                    notifyOnlyOnChange: scheduleMode !== 'once' && onlyChanges,
                    ...(saveResults || editingRoutine?.saveResults ? { saveResults } : {}),
                    ...(planSkill ? { skillId: planSkill } : editingRoutine?.skillId ? { skillId: null } : {}),
                  };
                  if (editingRoutine) {
                    await api(
                      `/api/bots/${bot.botId}/routines/${editingRoutine.id}`,
                      { expectedRevision: editingRoutine.revision ?? 1, patch: body },
                      'PATCH',
                    );
                    await finishRoutine();
                  } else {
                    const goal = goalChoice && { goalId: goalChoice.goalId, expectedRevision: goalChoice.revision };
                    const input = { ...body, ...(goal ? { goal } : {}), ...(initialCheck ? { checkOnSave: true } : {}) };
                    await createPlan({
                      request: { ...input, requestId: requestId(routineIntent, JSON.stringify(input)) },
                      reviewedGoal: goalChoice,
                    });
                  }
                });
              }}
            >
              {routineDraft?.fromComposer && !editingRoutine && (
                <p className="details-caption">{watching
                  ? '选择核对时间。首次只记录状态，之后状态改变时才运行任务。'
                  : `选择执行时间并确认后，${bot.name} 会按计划运行这项任务。`}聊天草稿会保留。</p>
              )}
              {(draftGoal || draftSource) && (
                <p className="details-caption">
                  <strong className="routine-author">由「{bot.name}」执行</strong>
                  {draftGoal ? `已填入目标「${draftGoal.title}」的每次交付，请核对任务内容并选择执行时间。`
                    : (draftSource?.version ?? 1) > 1
                      ? '下方是修订时的请求，请改成每次要做的事。' : '请核对每次要做的事和时间。'}
                </p>
              )}
              {!active && <p role="alert">负责助手已不可用，请先恢复助手。</p>}
              <label>
                名称
                <input disabled={busy} value={routineName} maxLength={PLAN_NAME_MAX} required
                  onChange={e => setRoutineName(e.target.value)} />
              </label>
              <label>
                任务内容
                <textarea className="routine-prompt" disabled={busy} value={prompt} maxLength={PLAN_PROMPT_MAX} required
                  onChange={e => setPrompt(e.target.value)} />
              </label>
              <label>
                执行计划
                <select disabled={busy} required value={scheduleMode}
                  onChange={e => setScheduleMode(e.target.value as typeof scheduleMode)}>
                  {!scheduleMode && <option value="" disabled>请选择执行计划</option>}
                  <option value="daily">每天</option>
                  <option value="workdays">工作日（周一至周五）</option>
                  <option value="weekly">每周指定日期</option>
                  <option value="interval">固定间隔</option>
                  <option value="once" disabled={watching}>仅执行一次</option>
                  <option value="mail" disabled={!!planApp || selectingApp}>新邮件到达时</option>
                </select>
              </label>
              {!scheduleMode ? null : scheduleMode === 'mail' ? (
                <>
                  {mailFoldersFailed ? (
                    <p className="details-caption panel-row-warning">
                      {MAIL_FOLDERS_FAILED}
                      <button type="button" className="routine-inline-action" disabled={busy} onClick={() => setMailRead(n => n + 1)}>
                        重新读取
                      </button>
                    </p>
                  ) : !mailFolders ? (
                    <p className="details-caption" role="status">正在读取已授权的邮箱文件夹…</p>
                  ) : mailFolders.length === 0 ? (
                    <p className="details-caption panel-row-warning">{NO_MAIL_FOLDER}</p>
                  ) : (
                    <label>
                      邮箱文件夹
                      <select disabled={busy} value={mailbox} required onChange={e => setMailbox(e.target.value)}>
                        <option value="">选择已授权的文件夹</option>
                        {mailFolders?.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                        {mailbox && mailFolders && !mailFolders.some(folder => folder.id === mailbox) && (
                          <option value={mailbox}>{`${mailFolderName(mailbox)}（已不再授权）`}</option>
                        )}
                      </select>
                    </label>
                  )}
                  <label>
                    收件人地址（可选；也可只写别名，如 +minutes 对应 me+minutes@…）
                    <input
                      disabled={busy}
                      value={mailTo}
                      maxLength={MAIL_TRIGGER_FILTER_CHARACTERS}
                      placeholder="+minutes"
                      onChange={e => setMailTo(e.target.value)}
                    />
                  </label>
                  <label>
                    发件人包含（可选）
                    <input disabled={busy} value={mailFrom} maxLength={MAIL_TRIGGER_FILTER_CHARACTERS}
                      onChange={e => setMailFrom(e.target.value)} />
                  </label>
                  <label>
                    主题包含（可选）
                    <input disabled={busy} value={mailSubject} maxLength={MAIL_TRIGGER_FILTER_CHARACTERS}
                      onChange={e => setMailSubject(e.target.value)} />
                  </label>
                  <p className="details-caption">{MAIL_TRIGGER_NOTE}</p>
                </>
              ) : scheduleMode === 'interval' ? (
                <label>
                  执行间隔（分钟）
                  <input
                    type="number"
                    disabled={busy}
                    min={5}
                    max={43200}
                    value={interval}
                    required
                    onChange={e => setIntervalMinutes(Number(e.target.value))}
                  />
                </label>
              ) : scheduleMode === 'once' ? (
                <label>
                  执行日期与时间（上海）
                  <input disabled={busy} type="datetime-local" value={onceAt} required onChange={e => setOnceAt(e.target.value)} />
                </label>
              ) : (
                <>
                  <label>
                    执行时间（上海，可用逗号分隔）
                    <input disabled={busy} value={scheduleTime} placeholder="09:00, 18:00" required
                      onChange={e => setScheduleTime(e.target.value)} />
                  </label>
                  {scheduleMode === 'weekly' && (
                    <fieldset className="routine-weekdays" disabled={busy}>
                      <legend>执行日期</legend>
                      {['日', '一', '二', '三', '四', '五', '六'].map((day, index) => (
                        <label key={day}>
                          <input
                            type="checkbox"
                            checked={weekdays.includes(index)}
                            onChange={e =>
                              setWeekdays(value => (e.target.checked ? [...value, index].sort() : value.filter(d => d !== index)))
                            }
                          />
                          周{day}
                        </label>
                      ))}
                    </fieldset>
                  )}
                </>
              )}
              {upcoming.length > 0 && (
                <p className="routine-preview">
                  {watching ? '接下来核对 ' : '接下来：'}
                  {upcoming.map((run, index) => (
                    <span key={run}>{index > 0 && '、'}<span className="routine-preview-run">{upcomingTime(run)}</span></span>
                  ))}
                </p>
              )}
              {scheduleMode !== 'mail' && (
                <PlanAppSource
                  botId={bot.botId}
                  disabled={busy || !active || watching}
                  value={planApp}
                  receipt={originalReceipt}
                  inherited={lockedApp}
                  canManage={!props.draftNavigation || !!routineDraft?.fromComposer}
                  open={selectingApp}
                  onOpen={setSelectingApp}
                  onChange={value => { setPlanApp(value); setError(''); }}
                />
              )}
              {canWatch && !selectingApp && (
                <IssueWatchField input={watchInput} number={number} repo={planApp.resource} disabled={busy || !active}
                  suggested={issueInDraft(prompt, planApp)?.number}
                  onInput={value => { setWatchInput(value); setError(''); }}
                  saved={scopeChanged || stalePlan ? undefined : observed ?? editingRoutine}
                  botId={bot.botId} onChecked={() => void readDetails()} />
              )}
              {((skills?.length ?? 0) > 0 || planSkill) && (
                <label>
                  按技能执行（可选）
                  <select disabled={busy} value={planSkill} onChange={e => setPlanSkill(e.target.value)}>
                    <option value="">不指定</option>
                    {skills?.map(skill => <option key={skill.skillId} value={skill.skillId}>{skill.name}</option>)}
                    {planSkill && skills && !skills.some(skill => skill.skillId === planSkill) && (
                      <option value={planSkill}>已归档的技能</option>
                    )}
                    {planSkill && !skills && <option value={planSkill}>当前技能</option>}
                  </select>
                </label>
              )}
              {!editingRoutine ? (
                <RoutineGoalField disabled={busy} goals={goals} selected={goalChoice}
                  onSelect={value => { setGoalChoice(value); setError(''); }} />
              ) : goalByPlan.has(editingRoutine.id) && (
                <p className="details-caption">关联目标 · {goalByPlan.get(editingRoutine.id)}。可在「目标」中更改关联。</p>
              )}
              {scheduleMode !== 'once' && (
                <label className="routine-option">
                  <input disabled={busy} type="checkbox" checked={onlyChanges} onChange={e => setOnlyChanges(e.target.checked)} />
                  {watching ? '运行后，只在结果有变化时提醒我' : '只在结果有变化时提醒我'}（没有变化的结果仍会保存在聊天里）
                </label>
              )}
              <label className="routine-option">
                <input disabled={busy} type="checkbox" checked={saveResults} onChange={e => setSaveResults(e.target.checked)} />
                <span>
                  自动保存每次交付到「成果」
                  {saveResults && (
                    <small>每次单独保存一份。提问、待确认和截断的回复会跳过。
                      {scheduleMode !== 'once' && onlyChanges && '标为无变化的回复也会跳过。'}
                    </small>
                  )}
                </span>
              </label>
              {scheduleMode !== 'once' && (
                <label>
                  截止日期（可选，含当天，上海时间）
                  <input disabled={busy} type="date" value={until} onChange={e => setUntil(e.target.value)} />
                </label>
              )}
              {source && (
                <fieldset className="routine-source-choice" disabled={busy}>
                  <legend>
                    基于成果《{source.title}》
                    {draftSource?.version && ` · 第 ${draftSource.version} 版`}
                    {draftSource && ` · ${date(draftSource.createdAt)}`}
                  </legend>
                  <label>
                    <input
                      type="radio"
                      name="routine-materials"
                      checked={source.materials === 'snapshot'}
                      onChange={() => setSource({ ...source, materials: 'snapshot' })}
                    />
                    {!draftSource ? '固定当时的资料快照' : draftSource.snapshotNotes
                      ? `固定当时的 ${draftSource.snapshotNotes} 篇资料快照` : '固定当时的输入（没有附带资料）'}
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="routine-materials"
                      checked={source.materials === 'latest'}
                      onChange={() => setSource({ ...source, materials: 'latest' })}
                    />
                    每次读取这个助手的最新资料
                  </label>
                  <p className="details-caption">届时以这份成果和当时的请求为基准重做，不读取之后的聊天。</p>
                  <p className="details-caption">
                    {source.materials === 'latest'
                      ? '按运行时的资料库读取，不沿用原先的筛选和临时附件。'
                      : '沿用当时的资料摘要和附件，检索限于快照中仍有效的资料。'}
                    {planApp ? '记忆和目标以运行时为准，应用只能读取上方指定的资料。' : '记忆、目标和应用权限以运行时为准。'}
                  </p>
                  {editingRoutine?.source && (
                    <button type="button" className="routine-source-release" disabled={busy} onClick={() => setSource(undefined)}>
                      {planApp ? '解除成果绑定，保留应用限定' : '解除绑定，改为按当时的聊天执行'}
                    </button>
                  )}
                </fieldset>
              )}
              <p className="details-caption">{ROUTINES_RUN_HERE}</p>
              {newWatch && <label className="routine-option">
                <input type="checkbox" checked={checkOnSave} disabled={busy}
                  onChange={event => { setCheckOnSave(event.target.checked); setError(''); }}/>
                <span>添加时先核对一次
                  <small>{checkOnSave
                    ? '读取当前状态作为比较起点，不调用模型。核对失败时不添加计划。'
                    : '首次到点才记录状态，此前的变化不会触发任务。'}</small>
                </span>
              </label>}
              {newWatch && error && !readError && <p role="alert" className="details-error">{errorMessage(error)}</p>}
              <div className="routine-form-actions" ref={newWatch && !readError ? createActions : undefined}>
                <button
                  className="details-primary"
                  disabled={!active || busy || !scheduleMode || selectingApp || invalidWatch || staleChoice(goals, goalChoice)
                    || (scheduleMode === 'mail' && (mailFoldersFailed || !mailFolders?.length))}
                >
                  {editingRoutine ? '保存计划' : initialCheck ? (busy ? '正在核对…' : '核对并添加') : '添加计划'}
                </button>
                <button type="button" disabled={busy} onClick={cancelRoutine}>
                  取消
                </button>
                {editingRoutine && (
                  <button type="button" className="routine-delete" disabled={busy} onClick={() => askDelete(editingRoutine)}>
                    删除计划
                  </button>
                )}
              </div>
            </form>
        </div>
        {deleteDialog}
      </>
    );
  }
  if (view !== 'page') {
    return (
      <>
        <div className="panel-subhead">
          <button className="panel-round" aria-label="返回详情" onClick={() => setView('page')}><Icon name="back"/></button>
          {VIEW_TITLES[view] && <strong className="panel-top-title">{VIEW_TITLES[view]}</strong>}
        </div>
        {errorBox}
        {readNote}
        {view === 'library' && (
          <LibraryPanel botId={bot.botId} entries={data?.library} readState={read.status} active={active} onRefresh={refresh} />
        )}
        {view === 'capabilities' && (
          <section className="panel-group">
            <div className="panel-card">
              {capabilityList({ web: capabilities?.web ?? false, webSearch: webSearchStatus, isMain: bot.isMain }).map(item => (
                <PanelRow key={item.label} title={item.label} note={item.note}>
                  <span className={`settings-state-tag capability-state ${item.state}`}>{CAPABILITY_STATE_LABELS[item.state]}</span>
                </PanelRow>
              ))}
            </div>
          </section>
        )}
        {view === 'skills' && <BotSkills botId={bot.botId} disabled={!active || busy} />}
        {view === 'connectors' && <BotConnectors botId={bot.botId} disabled={!active || busy} />}
        {view === 'memory' && !data && (
          <section className="details-section memory-section">
            <div className="details-section-heading"><h3>记忆</h3></div>
            <p className="details-empty">
              {detailsUnavailable ? '暂时无法读取记忆，请重新加载助手详情。' : '正在加载…'}
            </p>
          </section>
        )}
        {view === 'memory' && data && (
          <MemorySection
            memories={data?.memories ?? []}
            disabled={!active || busy || !data}
            onCancel={() => setError('')}
            onAdd={async (content, when, requestId, layer) => {
              const saved = await mutate(async () => {
                await api(`/api/bots/${bot.botId}/memories`, { content, when, requestId, layer });
              });
              // Close the confirmed form immediately; a slow list refresh must not invite another write.
              if (saved) void refresh();
              return saved;
            }}
            onEdit={async (memory, content, when, layer) => {
              setError('');
              const patch = { expectedRevision: memory.revision, content, when, layer };
              return saveMemoryRevision(
                () => api(`/api/bots/${bot.botId}/memories/${memory.id}`, patch, 'PATCH'),
                async () => Boolean(await readDetails()),
                setBusy,
              );
            }}
            onDelete={memory =>
              mutate(async () => {
                await api(`/api/bots/${bot.botId}/memories/${memory.id}`, {}, 'DELETE');
                await refresh();
              })
            }
          />
        )}
        {view === 'computer' && (
          <section className="panel-group">
            <div className="panel-card panel-computer">
              <span className="panel-computer-art" aria-hidden="true">
                <Icon name="spark" />
                <span className={`panel-computer-dot ${data?.computer.connected ? 'on' : ''}`} />
              </span>
              <strong>{computerNote}</strong>
              <small>{data?.computer.hostLabel ?? ''}</small>
            </div>
            <p className="panel-caption">{bot.name} 的运行设备 · 所有助手共用</p>
            {data && (
              <div className="panel-card">
                <div className="panel-row"><span className="panel-row-title">设备</span><span>{data.computer.deviceLabel}</span></div>
                <div className="panel-row"><span className="panel-row-title">环境</span><span>{data.computer.environment ?? '默认'}</span></div>
                <div className="panel-row">
                  <span className="panel-row-title">保存方式</span>
                  <span>{data.computer.persistent ? '本机持久保存' : '临时运行'}</span>
                </div>
                <div className="panel-row">
                  <span className="panel-row-title">可用能力</span>
                  <span>{data.computer.capabilities.length ? data.computer.capabilities.join(' · ') : '暂无'}</span>
                </div>
                <a className="panel-row panel-link" href="#settings/general">
                  <span className="panel-row-title">在手机上使用</span>
                  <span aria-hidden="true">›</span>
                </a>
              </div>
            )}
            <ComputerPanel />
            <p className="panel-caption">这是 Dailybot 所在的电脑；Bot 只能在这台电脑上运行命令，不能远程操作其他电脑。</p>
          </section>
        )}
        {view === 'runs' && (
          <TaskPanel tasks={tasks} onCancel={props.onCancelTask} onRetry={props.onRetryTask} retryingTaskId={props.retryingTaskId} />
        )}
      </>
    );
  }
  const recentLibrary = [...(data?.library ?? [])]
    .sort((a, b) => Date.parse(b.updatedAt ?? b.createdAt) - Date.parse(a.updatedAt ?? a.createdAt))
    .slice(0, RECENT_ROWS);
  const recentTasks = [...tasks].reverse().slice(0, RECENT_ROWS);
  return (
    <>
      {creationReceipt}
      {!data && readError ? <PanelReadNotice>{errorBox}</PanelReadNotice> : errorBox}
      {readNote}
      <section className="panel-profile">
          <div
            className={`details-avatar${bot.isMain ? ' main' : ''}`}
            style={{ background: bot.isMain ? 'var(--accent)' : avatarColor(bot.color) }}
          ><Icon name="spark" /></div>
          <strong className="panel-name">{bot.name}</strong>
          <span className="panel-role">
            {bot.isMain ? '主助手' : '专业助手'}
            {bot.status !== 'active' && ` · ${bot.status === 'archived' ? '已归档' : '正在归档'}`}
          </span>
          <PanelIdentityActions/>
          <p className="panel-purpose" title={bot.purpose}>{bot.purpose}</p>
        </section>
      <ResponsibilitySummary
        summary={data?.responsibility}
        routines={data?.routines ?? []}
        connected={data?.computer.connected}
        active={active}
        unavailable={detailsUnavailable}
      />
      <section className="panel-group">
        <div className="panel-group-heading">
          <h3>计划</h3>
          <button aria-label="添加计划" disabled={!active || busy} onClick={() => openRoutine()}>
            <Icon name="plus"/>
          </button>
        </div>
        <div className="panel-card">
                {!data ? (
                  <p className="details-empty">{detailsUnavailable ? '暂时无法读取计划。' : '正在加载…'}</p>
                ) : !data.routines.length && created && read.status !== 'ready' ? (
                  <p className="details-empty">计划列表尚未更新。</p>
                ) : data.routines.length === 0 ? (
                  <p className="details-empty">还没有计划。点 + 添加，或在聊天里说“每天 9 点……”。</p>
                ) : (
                  data.routines.map(r => (
                    <RoutineEntry
                      key={r.id}
                      routine={r}
                      goal={goalByPlan.get(r.id)}
                      lastTask={tasks.find(task => task.taskId === r.lastTaskId)}
                      delivery={r.lastTaskId ? data.deliveries?.[r.lastTaskId] : undefined}
                      skillName={skills ? skills.find(skill => skill.skillId === r.skillId)?.name ?? null : undefined}
                      disabled={busy || !active}
                      onToggle={() => r.issueBlock ? setRecovery(r.issueBlock) :
                        void mutate(async () => {
                          try {
                            await api(`/api/bots/${bot.botId}/routines/${r.id}/state`, {
                              paused: !r.paused, expectedRevision: r.revision ?? 1,
                            });
                          } finally {
                            await refresh();
                          }
                        })
                      }
                      onEdit={() => openRoutine(r)}
                      onDelete={() => askDelete(r)}
                    />
                  ))
                )}
              </div>
        {data && data.routines.length > 0 && <p className="details-caption routines-run-here">{ROUTINES_RUN_HERE}</p>}
      </section>
      <section className="panel-group">
        <div className="panel-group-heading">
          <h3>资料</h3>
          <button className="panel-more" onClick={() => setView('library')}>全部{data ? ` ${data.library.length}` : ''} ›</button>
        </div>
        <div className="panel-card">
          {!data ? (
            <p className="details-empty">{detailsUnavailable ? '暂时无法读取资料。' : '正在加载…'}</p>
          ) : recentLibrary.length === 0 ? (
            <p className="details-empty">还没有资料。打开“全部”添加笔记或导入文件。</p>
          ) : (
            recentLibrary.map(note => (
              <button key={note.id} className="library-row" onClick={() => setView('library')}>
                <span className="library-tile" aria-hidden="true">{fileKind(note)}</span>
                <span className="library-row-text">
                  <span>{note.title}</span>
                  <small>{changedOn(note)} · 第 {note.revision ?? 1} 版</small>
                </span>
              </button>
            ))
          )}
        </div>
      </section>
      <section className="panel-group">
        <h3>能力</h3>
        <div className="panel-card">
          <PanelRow title="允许读取公开网页" note="搜索网页、打开消息里的链接" noteId={webHint}>
            <SettingsSwitch
              aria-label="允许读取公开网页"
              aria-describedby={webHint}
              checked={capabilities?.web ?? false}
              disabled={!active || busy || !capabilities}
              onCheckedChange={checked => {
                if (capabilities && checked !== capabilities.web) void toggleWebCapability();
              }}
            />
          </PanelRow>
          <ProfileRow title="可用能力" note="这个助手现在能做什么" onClick={() => setView('capabilities')} />
          <ProfileRow title="技能" note="按技能执行任务" onClick={() => setView('skills')} />
          <ProfileRow title="连接" note="外部应用与服务" onClick={() => setView('connectors')} />
          <ProfileRow
            title="记忆"
            note={data ? `${data.memories?.length ?? 0} 条` : detailsUnavailable ? '暂时无法读取记忆。' : '正在读取…'}
            onClick={() => setView('memory')}
          />
          <ProfileRow title="电脑" note={computerNote} onClick={() => setView('computer')} />
          <p className="panel-card-note">{bot.isMain ? MAIN_ROLE : SPECIALIST_ROLE}</p>
        </div>
      </section>
      <section className="panel-group">
        <div className="panel-group-heading">
          <h3>最近运行</h3>
          <button className="panel-more" title="查看已加载的全部运行记录" onClick={() => setView('runs')}>
            全部 {tasks.length} ›
          </button>
        </div>
        <div className="panel-card">
          {recentTasks.length === 0 ? (
            <p className="details-empty">还没有运行记录。交代第一件事，这里会记录它的进展。</p>
          ) : (
            recentTasks.map(task => (
              <button
                key={task.taskId}
                className="panel-row panel-link"
                disabled={!onOpenTask}
                onClick={() => onOpenTask?.(task.taskId)}
              >
                <PanelRowText title={taskDisplayPrompt(task)} note={<>
                  {[shanghaiTime(task.createdAt), runTrigger(task)].filter(Boolean).join(' · ')} · <TaskOutcome task={task} />
                  <RunSource task={task} />
                </>} />
                <span aria-hidden="true">›</span>
              </button>
            ))
          )}
        </div>
      </section>
      {deleteDialog}
    </>
  );
}

// Reports only what the host knows: whether its environment is connected and this assistant's queued or running tasks.
function computerState(data: Details | undefined, running: number): string {
  if (!data) return '正在读取…';
  if (!data.computer.connected) return '运行环境未连接';
  return running ? `正在处理 ${running} 件事` : '空闲，随时可以开始';
}

const changedOn = (note: LibraryEntry) => new Date(note.updatedAt ?? note.createdAt).toLocaleDateString('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
});

/** A row of the assistant page that opens one of its sub-views. */
function ProfileRow({ title, note, onClick }: { title: string; note: string; onClick: () => void }) {
  return (
    <button className="panel-row panel-link" onClick={onClick}>
      <PanelRowText title={title} note={note} />
      <span aria-hidden="true">›</span>
    </button>
  );
}
