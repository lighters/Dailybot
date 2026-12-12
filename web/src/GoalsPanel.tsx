import { useEffect, useRef, useState } from 'react';
import type { BotDefinition, TaskStatus } from '../../src/contracts/domain';
import {
  GOAL_PROGRESS_RUNS, type Goal, type GoalAction, type GoalProgress, type GoalProgressRun, type GoalStatus,
} from '../../src/contracts/goals';
import { Icon } from './icons';
import { ApiError } from './api';
import { GoalActiveRuns } from './GoalActiveRuns';
import { GoalDeliveryLinks, useDeliveryReader, type GoalBookmark, type OpenGoalPage } from './GoalDeliveryLinks';
import { shanghaiTime } from './shanghai-time';
import { coalesced, eventsTouch, subscribeProductEvents } from './events';
import type { MailTrigger } from '../../src/routines/mail-trigger';
import type { IssueWatch } from '../../src/contracts/issue-watch';

export type GoalPlan = {
  id: string;
  name: string;
  paused: boolean;
  nextRunAt?: string;
  lastError?: string;
  pausedByGoal?: string;
  trigger?: MailTrigger;
  issueWatch?: IssueWatch;
  until?: string;
  mailStatus?: { checkedAt?: string; lastPollError?: string; resetAt?: string };
};

type GoalsPanelProps = {
  goals: Goal[];
  bots: BotDefinition[];
  busy: boolean;
  /** Resolves when the change is saved; a refused one shows its reason here. */
  onAct: (goal: Goal, action: GoalAction) => Promise<void>;
  onOpenChat: (botId: string) => void;
  onDraftPlan?: (goal: Goal) => void;
  /** The plans of an assistant, for linking them to its goal. */
  loadPlans: (botId: string) => Promise<GoalPlan[]>;
  onLink: (goal: Goal, routineId: string, linked: boolean) => Promise<void>;
  loadProgress: (goalId: string) => Promise<GoalProgress>;
  onOpenRun: (botId: string, taskId: string) => void;
  onOpenPage?: OpenGoalPage;
  returnToGoal?: GoalBookmark;
};

const GROUPS: { title: string; statuses: GoalStatus[] }[] = [
  { title: '进行中', statuses: ['active'] },
  { title: '已暂停', statuses: ['paused'] },
  { title: '已完成或结束', statuses: ['done', 'ended'] },
];
const STATUS_LABELS: Record<GoalStatus, string> = { active: '进行中', paused: '已暂停', done: '已完成', ended: '已结束' };
const GOAL_SCOPE_NOTE = '目标记录持续跟进的约定，不会自动创建定时计划。';
const GOAL_SOURCE_NOTE = '完成条件、每次交付和第一步来自创建时的目标提议；第一步不会随运行更新。';
const PLAN_SCOPE_NOTE = '开关只关联已有计划，不会扩大权限。取消关联会保留计划和当前的暂停状态。';
// Completing or ending cannot be undone, so each takes a second click on the same button.
// The confirm names the goal: by the actions at the bottom of the page its title may be scrolled out of view. The title
// is shortened so the button stays on one line, and 不能撤销 is never split.
const ACTION_LABELS: Record<GoalAction, { label: string; confirm?: string }> = {
  pause: { label: '暂停' },
  resume: { label: '继续' },
  complete: { label: '标为完成', confirm: '确认完成' },
  end: { label: '结束目标', confirm: '确认结束' },
};
const CONFIRM_TITLE_CHARACTERS = 12;
const shortTitle = (title: string) => {
  const characters = Array.from(title);
  return characters.length > CONFIRM_TITLE_CHARACTERS ? `${characters.slice(0, CONFIRM_TITLE_CHARACTERS).join('')}…` : title;
};
const validTime = (value?: string): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
export function goalPlanSummary(goal: Goal, plan: GoalPlan, now = Date.now()): { text: string; warning: boolean } {
  const parts: string[] = [];
  if (plan.issueWatch) parts.push(`核对 #${plan.issueWatch.number}，状态改变时运行`);
  const linked = goal.routineIds?.includes(plan.id);
  const heldHere = linked && plan.pausedByGoal === goal.goalId;
  let warning = false;
  if (plan.paused) {
    parts.push(heldHere && goal.status === 'paused' ? '随目标暂停'
      : heldHere && goal.status === 'active' && goal.pausedRoutineIds?.includes(plan.id)
        ? '已暂停 · 没能随目标恢复' : '已暂停');
    if (plan.lastError) {
      parts.push(`暂停原因：${plan.lastError}`);
      warning = true;
    }
  } else {
    if (linked && goal.status === 'paused') parts.push('此计划未暂停');
    if (plan.trigger) {
      const checked = plan.mailStatus?.checkedAt;
      const reset = plan.mailStatus?.resetAt;
      parts.push('新邮件触发');
      parts.push(validTime(checked) ? `上次检查 ${shanghaiTime(checked)}（上海时间）` : '尚无检查记录');
      if (validTime(reset)) parts.push(`文件夹重建记录 ${shanghaiTime(reset)}`);
      if (plan.mailStatus?.lastPollError) {
        parts.push(`上次检查记录：${plan.mailStatus.lastPollError}`);
        warning = true;
      }
    } else {
      const next = plan.nextRunAt;
      parts.push(validTime(next)
        ? `${Date.parse(next) > now ? '下次计划时间' : '原定时间'} ${shanghaiTime(next)}（上海时间）`
        : '尚无下一次计划时间');
    }
    if (plan.lastError) {
      parts.push(`计划上次记录：${plan.lastError}`);
      warning = true;
    }
  }
  if (plan.until && /^\d{4}-\d{2}-\d{2}$/u.test(plan.until)) parts.push(`截止日期 ${plan.until}`);
  return { text: parts.join(' · '), warning };
}
const plansCaption = (goal: Goal, botName: string, plans: GoalPlan[] | undefined) => {
  if (goal.status === 'done' || goal.status === 'ended') return `${SETTLED_LABELS[goal.status]}，计划不再随它暂停或恢复。`;
  if (!plans) return '正在读取计划…';
  if (!plans.length) return `「${botName}」还没有计划。`;
  return '打开的计划属于这个目标：随目标暂停、结束；继续目标时，只恢复因暂停目标而停下的计划。'
    + '已过截止日期或技能已归档的计划不能恢复。';
};
const SETTLED_LABELS = { done: '目标已完成', ended: '目标已结束' } as const;
// The step on the card is written once, when the goal is made: it is the first step, and a settled goal shows its state.
const rowState = (goal: Goal) =>
  goal.status === 'done' || goal.status === 'ended' ? STATUS_LABELS[goal.status] : `第一步：${goal.nextStep}`;
const ACTIONS_FOR: Record<GoalStatus, GoalAction[]> = {
  active: ['pause', 'complete', 'end'], paused: ['resume', 'complete', 'end'], done: [], ended: [],
};
const RUN_STATUS: Record<TaskStatus, string> = {
  queued: '等待运行', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已取消',
};
const RUN_KIND: Record<GoalProgressRun['kind'], string> = {
  scheduled: '计划运行', manual: '手动运行', mail: '邮件触发', revision: '文档修订',
};
function runState(run: GoalProgressRun): string {
  if (run.cancellationPending) return '正在停止';
  const state = RUN_STATUS[run.status];
  if (!run.pendingQuestion) return state;
  return run.status === 'succeeded' ? '等你回答' : `${state} · 等你回答`;
}
const RUN_SCOPE_NOTE = `只列提交时已归属这个目标的最近 ${GOAL_PROGRESS_RUNS} 次运行；任务完成不代表目标完成。`;
const NO_RECORDED_RUNS = '尚无记录归属的运行；旧记录不推断。';
const CONNECTED_POLL_MS = 30_000;
const DISCONNECTED_POLL_MS = 1_000;

function GoalRecentRuns({ goal, loadProgress, onOpenRun, onOpenPage, bookmark }: {
  goal: Goal;
  loadProgress: GoalsPanelProps['loadProgress'];
  onOpenRun: GoalsPanelProps['onOpenRun'];
  onOpenPage?: OpenGoalPage;
  bookmark?: GoalBookmark;
}) {
  const [progress, setProgress] = useState<GoalProgress>();
  const runs = progress?.runs;
  const reloadNow = useRef<(comparing?: boolean) => Promise<GoalProgress | undefined>>(async () => undefined);
  const [restore, setRestore] = useState(bookmark);
  useEffect(() => {
    if (runs) setRestore(undefined);
  }, [runs]);
  const reader = useDeliveryReader(goal.goalId, goal.botId, runs, onOpenPage);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let asked = 0;
    let shown = 0;
    let latest: GoalProgress | undefined;
    let timer: number | undefined;
    setProgress(undefined);
    setError('');
    const read = async (comparing = false) => {
      if (!active) return;
      const sequence = ++asked;
      try {
        const progress = await loadProgress(goal.goalId);
        if (!active) return;
        if (sequence <= shown) return latest;
        shown = sequence;
        latest = progress;
        setProgress(progress);
        setError('');
        return progress;
      } catch (e) {
        if (!active) return;
        if (sequence <= shown) return latest;
        shown = sequence;
        latest = undefined;
        // Keep the retry control on transient errors, never verify a period from a stale progress response.
        if (comparing && !(e instanceof ApiError && [403, 404, 409].includes(e.status))) return;
        setProgress(undefined);
        setError((e as Error).message);
      }
    };
    const resetTimer = (connected: boolean) => {
      if (timer) window.clearInterval(timer);
      timer = window.setInterval(() => {
        if (!document.hidden) void read();
      }, connected ? CONNECTED_POLL_MS : DISCONNECTED_POLL_MS);
    };
    const reload = coalesced(async () => { await read(); });
    reloadNow.current = read;
    void read();
    resetTimer(false);
    const unsubscribe = subscribeProductEvents({
      onEvents(events) {
        if (eventsTouch(events, { botId: goal.botId, types: ['task.updated', 'question.updated'] })) reload();
      },
      onReset() { void read(); },
      onConnection(connected) { resetTimer(connected); },
    });
    return () => {
      active = false;
      if (timer) window.clearInterval(timer);
      unsubscribe();
    };
  }, [goal.goalId, goal.botId, goal.revision, loadProgress]);
  const active = progress && (progress.activeRuns ?? []);
  const underway = new Set(active?.map(run => run.taskId));
  const recent = runs?.filter(run => !underway.has(run.taskId) || run.pendingQuestion || run.deliverable);
  const history = recent?.length === 0 && active?.length ? null : (
    <section className="goal-runs" aria-label="最近运行">
      <h3>最近运行</h3>
      <p className="details-caption">{RUN_SCOPE_NOTE}</p>
      {error ? <p className="error" role="alert">最近运行暂时无法读取：{error}</p>
        : !recent ? <p className="details-caption">正在读取最近运行…</p>
          : recent.length === 0 ? <p className="details-caption">{NO_RECORDED_RUNS}</p>
            : (
              <div className="panel-card">
                {recent.map(run => (
                  <article className="panel-row goal-run" key={run.taskId} data-task-id={run.taskId}>
                    <div className="panel-row-main">
                      <span className="panel-row-title">{run.routine?.name ?? RUN_KIND[run.kind]}</span>
                      <small>{RUN_KIND[run.kind]} · {runState(run)}
                        {!run.live && ' · 模拟运行'}</small>
                      <small>{shanghaiTime(run.createdAt)} · 目标第 {run.goalRevision} 版</small>
                      {run.pendingQuestion && (
                        <small>{run.pendingQuestion.title}：{run.pendingQuestion.prompts.join('；')}</small>
                      )}
                      {run.deliverable && !onOpenPage && (
                        <small>成果：{run.deliverable.title} · 第 {run.deliverable.version} 版</small>
                      )}
                    </div>
                    <button className="settings-button" onClick={() => onOpenRun(goal.botId, run.taskId)}>查看记录</button>
                    {run.deliverable && onOpenPage && (
                      <GoalDeliveryLinks
                        key={run.deliverable.id}
                        botId={goal.botId}
                        current={{ ...run.deliverable, taskId: run.taskId }}
                        comparison={run.comparison}
                        recheck={() => reloadNow.current(true)}
                        reader={reader}
                        restore={restore?.row === run.taskId ? restore : undefined}
                      />
                    )}
                  </article>
                ))}
              </div>
            )}
    </section>
  );
  return (
    <>
      <GoalActiveRuns goal={goal} active={active} refresh={() => reloadNow.current()} onOpenRun={onOpenRun} />
      {history}
    </>
  );
}

/**
 * 目标 (R7-01 direction A): what the user asked assistants to keep pushing, by state only; cards waiting for the user
 * are in 待处理, not here (Owner, 2026-10-27). A row opens the goal's page with its terms and the user's own actions;
 * the work itself happens in the assistant's chat.
 */
export function GoalsPanel({
  goals, bots, busy, onAct, onOpenChat, onDraftPlan, loadPlans, onLink, loadProgress, onOpenRun, onOpenPage, returnToGoal,
}: GoalsPanelProps) {
  const [openId, setOpenId] = useState(returnToGoal?.goalId);
  const [bookmark, setBookmark] = useState(returnToGoal);
  const feedbackVisit = useRef(0);
  const [arming, setArming] = useState<GoalAction>();
  const [error, setError] = useState('');
  // The action buttons change or go away after an action; the page's title keeps the keyboard's place.
  const title = useRef<HTMLElement>(null);
  const nameOf = (botId: string) => bots.find(bot => bot.botId === botId)?.name ?? '已删除的助手';
  const open = goals.find(goal => goal.goalId === openId);
  const [plans, setPlans] = useState<GoalPlan[]>();
  const [plansFor, setPlansFor] = useState<{ goalId: string; botId: string; revision: number }>();
  const [planError, setPlanError] = useState('');
  const [planErrorFor, setPlanErrorFor] = useState('');
  const [goalVersions, setGoalVersions] = useState<Record<string, number>>({});
  const [planChange, setPlanChange] = useState<{ goalId: string }>();
  const openBot = open?.botId;
  // Read again after each change of the goal: pausing or resuming it changes its plans too.
  const openRevision = open?.revision;
  const planReadKey = `${openId ?? ''}:${openBot ?? ''}:${openRevision ?? ''}`;
  useEffect(() => {
    setPlans(undefined);
    setPlansFor(undefined);
    setPlanError('');
    setPlanErrorFor('');
  }, [openId, openBot]);
  useEffect(() => {
    let active = true;
    let asked = 0;
    let shown = 0;
    let timer: number | undefined;
    if (!openBot || !openId || openRevision === undefined) return;
    const read = async () => {
      if (!active) return;
      const sequence = ++asked;
      try {
        const next = await loadPlans(openBot);
        if (!active || sequence <= shown) return;
        shown = sequence;
        setPlans(next);
        setPlansFor({ goalId: openId, botId: openBot, revision: openRevision });
        setPlanError('');
      } catch (e) {
        if (!active || sequence <= shown) return;
        shown = sequence;
        setPlanError((e as Error).message);
        setPlanErrorFor(planReadKey);
      }
    };
    const resetTimer = (connected: boolean) => {
      if (timer) window.clearInterval(timer);
      timer = window.setInterval(() => {
        if (!document.hidden) void read();
      }, connected ? CONNECTED_POLL_MS : DISCONNECTED_POLL_MS);
    };
    const reload = coalesced(read);
    void read();
    resetTimer(false);
    const unsubscribe = subscribeProductEvents({
      onEvents(events) {
        for (const event of events) {
          const revision = event.data.revision;
          if (event.type !== 'goal.updated' || event.data.goalId !== openId
            || typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) continue;
          setGoalVersions(previous => ({ ...previous, [openId]: Math.max(previous[openId] ?? 0, revision) }));
        }
        if (eventsTouch(events, { botId: openBot, types: ['routine.updated'] })) reload();
      },
      onReset() { void read(); },
      onConnection(connected) { resetTimer(connected); },
    });
    return () => {
      active = false;
      if (timer) window.clearInterval(timer);
      unsubscribe();
    };
  }, [openId, openBot, openRevision, loadPlans]);
  useEffect(() => () => { feedbackVisit.current++; }, []);
  const openGoal = (goalId: string) => {
    feedbackVisit.current++;
    setOpenId(goalId);
    setArming(undefined);
    setError('');
  };
  const close = () => {
    feedbackVisit.current++;
    setBookmark(undefined);
    setOpenId(undefined);
    setArming(undefined);
    setPlans(undefined);
    setPlansFor(undefined);
    setPlanError('');
    setPlanErrorFor('');
    setError('');
  };
  if (open) {
    const settled = open.status === 'done' || open.status === 'ended';
    const canDraft = open.status === 'active' && onDraftPlan && bots.some(bot => bot.botId === open.botId && bot.status === 'active');
    const knownPlans = plansFor?.goalId === open.goalId && plansFor.botId === open.botId ? plans : undefined;
    const goalCurrent = (goalVersions[open.goalId] ?? 0) <= open.revision && planChange?.goalId !== open.goalId;
    const plansCurrent = goalCurrent && Boolean(knownPlans) && plansFor?.revision === open.revision;
    const currentPlanError = goalCurrent && planErrorFor === planReadKey ? planError : '';
    const changePlans = async (write: () => Promise<void>) => {
      const pending = { goalId: open.goalId };
      setPlanChange(pending);
      try {
        await write();
        // Both goal actions and links commit the next revision, independently of when its list read arrives.
        setGoalVersions(previous => ({
          ...previous, [open.goalId]: Math.max(previous[open.goalId] ?? 0, open.revision + 1),
        }));
      } finally {
        setPlanChange(current => current === pending ? undefined : current);
      }
    };
    const act = async (action: GoalAction) => {
      if (ACTION_LABELS[action].confirm && arming !== action) {
        setArming(action);
        return;
      }
      const visit = feedbackVisit.current;
      setError('');
      try {
        await changePlans(() => onAct(open, action));
        if (visit !== feedbackVisit.current) return;
        setArming(undefined);
        title.current?.focus();
      } catch (e) {
        if (visit === feedbackVisit.current) setError((e as Error).message);
      }
    };
    return (
      <>
        <div className="panel-subhead">
          <button className="panel-round" aria-label="返回目标" onClick={close}>
            <Icon name="back"/>
          </button>
          <strong className="panel-top-title" ref={title} tabIndex={-1}>{open.title}</strong>
        </div>
        <section className="panel-group goal-page">
          <div className="panel-card">
            <div className="panel-row">
              <span className="panel-row-main">
                <small>状态</small>
                <span aria-live="polite">{STATUS_LABELS[open.status]}</span>
              </span>
            </div>
          </div>
          <GoalRecentRuns key={open.goalId} goal={open} loadProgress={loadProgress} bookmark={bookmark}
            onOpenRun={onOpenRun} onOpenPage={onOpenPage} />
          <div className="panel-card">
            {([
              ['完成条件', open.doneWhen], ['每次交付', open.deliverable],
              ...(settled ? [] : [['第一步', open.nextStep] as const]),
            ] as const).map(([label, value]) => (
              <div className="panel-row" key={label}>
                <span className="panel-row-main">
                  <small>{label}</small>
                  <span>{value}</span>
                </span>
              </div>
            ))}
            <div className="panel-row goal-owner">
              <span className="panel-row-main">
                <small>负责</small>
                <span className="goal-owner-name">{nameOf(open.botId)}</span>
              </span>
              <button
                className="settings-button"
                aria-label={`打开聊天：${nameOf(open.botId)}`}
                onClick={() => onOpenChat(open.botId)}
              >
                打开聊天
              </button>
            </div>
          </div>
          <p className="details-caption">创建于 {shanghaiTime(open.createdAt)}。{GOAL_SOURCE_NOTE}</p>
          <div className="panel-group-heading goal-plans-heading">
            <h3>「{nameOf(open.botId)}」的计划</h3>
            {canDraft && (
              <button type="button" className="panel-more" aria-label="为此目标添加计划"
                disabled={busy || !goalCurrent} onClick={() => onDraftPlan(open)}>
                添加计划
              </button>
            )}
          </div>
          {knownPlans && knownPlans.length > 0 && (
            <div className="panel-card">
              {knownPlans.map(plan => {
                // A plan follows one open goal at a time; another goal's plan is named, not offered.
                const owner = goals.find(other => other.goalId !== open.goalId && other.botId === open.botId
                  && (other.status === 'active' || other.status === 'paused') && other.routineIds?.includes(plan.id));
                const linked = (open.routineIds ?? []).includes(plan.id);
                const note = owner ? `属于目标「${owner.title}」` : linked ? '' : '未关联此目标';
                const summary = plansCurrent && !currentPlanError ? goalPlanSummary(open, plan) : undefined;
                return (
                  <div className="panel-row goal-plan" key={plan.id}>
                    <span className="panel-row-main">
                      <span className="panel-row-title">{plan.name}</span>
                      {!summary ? note && <small>{note}</small> : <small className={summary.warning ? 'panel-row-warning' : undefined}>
                        {[note, summary.text].filter(Boolean).join(' · ')}
                      </small>}
                    </span>
                    {/* Not disabled while a change saves, so the switch keeps the keyboard; a press until then is ignored. */}
                    <button
                      className="switch"
                      role="switch"
                      aria-checked={(open.routineIds ?? []).includes(plan.id)}
                      aria-label={`「${plan.name}」属于这个目标`}
                      disabled={settled || Boolean(owner)}
                      onClick={() => {
                        if (busy) return;
                        const linked = !(open.routineIds ?? []).includes(plan.id);
                        const visit = feedbackVisit.current;
                        void changePlans(() => onLink(open, plan.id, linked)).catch((err: Error) => {
                          if (visit === feedbackVisit.current) setError(err.message);
                        });
                      }}
                    />
                  </div>
                );
              })}
            </div>
          )}
          {currentPlanError ? <p className="error" role="alert">计划暂时无法读取：{currentPlanError}</p>
            : <p className="details-caption">{knownPlans && !plansCurrent
              ? '正在更新计划状态…' : plansCaption(open, nameOf(open.botId), knownPlans)}</p>}
          {!settled && !!knownPlans?.length && <p className="details-caption">{PLAN_SCOPE_NOTE}</p>}
          <div className="goal-actions">
            {ACTIONS_FOR[open.status].map(action => (
              <button
                key={action}
                className={action === 'end' ? 'settings-button danger' : 'settings-button'}
                disabled={busy}
                onClick={() => void act(action)}
              >
                {arming === action
                  ? <>{ACTION_LABELS[action].confirm}「{shortTitle(open.title)}」<span className="goal-undoable">（不能撤销）</span></>
                  : ACTION_LABELS[action].label}
              </button>
            ))}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </section>
      </>
    );
  }
  return (
    <section className="task-panel pending-panel" aria-label="目标列表">
      <p className="pending-intro">
        你交代要持续推进的事。点一项看完成条件和每次交付；暂停、完成或结束也在那里。{GOAL_SCOPE_NOTE}
      </p>
      {goals.length === 0 && <p className="results-empty">还没有目标。在聊天里说“帮我持续跟进……”，确认目标提议后会出现在这里。</p>}
      {GROUPS.map(group => {
        const rows = goals.filter(goal => group.statuses.includes(goal.status));
        if (!rows.length) return null;
        const labels = new Map<string, number>();
        const label = (goal: Goal) => `${goal.botId}:${goal.title}`;
        for (const goal of rows) labels.set(label(goal), (labels.get(label(goal)) ?? 0) + 1);
        return (
          <div key={group.title} className="pending-group">
            <h3>{group.title}</h3>
            {rows.map(goal => (
              <article key={goal.goalId} className="result-entry">
                <button className="result-open" onClick={() => openGoal(goal.goalId)}>
                  <strong>{goal.title}</strong>
                  {(labels.get(label(goal)) ?? 0) > 1 && <span>每次交付 · {goal.deliverable}</span>}
                  <span>{nameOf(goal.botId)} · {rowState(goal)} · {shanghaiTime(goal.updatedAt)}</span>
                </button>
              </article>
            ))}
          </div>
        );
      })}
    </section>
  );
}
