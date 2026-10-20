import { newRequestId } from './request-id';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BotCapabilities, BotDefinition, BotMemory, RoutineMaterials, RoutineSource, TaskRecord } from '../../src/contracts/domain';
import { api } from './api';
import { CAPABILITY_STATE_LABELS, capabilityList } from './capability-view';
import { BotConnectors } from './BotConnectors';
import { BotSkills } from './BotSkills';
import type { Skill } from '../../src/contracts/skills';
import { isConnectionError } from './ErrorBanner';
import { eventsTouch, subscribeProductEvents } from './events';
import { Icon } from './icons';
import { LibraryPanel, type LibraryEntry } from './LibraryPanel';
import { MemorySection } from './MemorySection';
import { ComputerPanel } from './ComputerStatus';
import { TaskOutcome, routineRunLabel } from './task-outcome';
import { deliveryFailed, deliveryLabel, type Delivery } from './notification-view';

type Schedule =
  | { kind: 'interval'; intervalMinutes: number }
  | { kind: 'calendar'; timeZone: 'Asia/Shanghai'; weekdays: number[]; times: string[] }
  | { kind: 'once'; at: string };
type Routine = {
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
  /** Last day the plan runs (Shanghai date); past it the host pauses the plan. */
  until?: string;
  /** Remind only when a run finds a change. */
  notifyOnlyOnChange?: boolean;
  /** The skill every run follows. */
  skillId?: string;
};
type Details = {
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
const TAB_LABELS = { Details: '概览', Library: '资料', Computer: '电脑' } as const;
// Plans run on this computer's host, not in a cloud: say so where plans are listed and made (R5-07).
const ROUTINES_RUN_HERE = '计划由这台电脑上的 Dailybot 执行，结果发回这个聊天。电脑睡眠、关机或 Dailybot 没在运行时不会执行，恢复后错过的只补跑一次。';
const MAIN_ROLE = '接收你的目标，可以把明确的子任务交给专业助手，并汇总结果。';
// Matches the handoff contract: a child task gets the goal and a Library snapshot, never the main chat.
const SPECIALIST_ROLE = '专注于自己的职责。主助手交办时，它只看到那次的目标和资料，不读你和主助手的聊天。';

type RoutineEntryProps = {
  routine: Routine;
  lastTask?: TaskRecord;
  delivery?: Delivery;
  disabled: boolean;
  onToggle: () => void;
  onEdit: () => void;
  /** The name of the plan's skill; null once it is archived, undefined while the list is not read. */
  skillName?: string | null;
};

export function RoutineEntry({ routine: r, lastTask, delivery, disabled, onToggle, onEdit, skillName }: RoutineEntryProps) {
  const runLabel = routineRunLabel(r, lastTask);
  const onceStarted = r.schedule?.kind === 'once' && Boolean(lastTask);
  const state = runLabel || (r.paused ? '已暂停' : `下次 ${date(r.nextRunAt)}`);
  return (
    <div className="panel-row">
      <button className="panel-row-main" disabled={disabled} onClick={onEdit}>
        <span className="panel-row-title">{r.name}</span>
        <small>
          {scheduleLabel(r)} · {state}{r.until ? ` · 截止 ${r.until}` : ''}{r.notifyOnlyOnChange ? ' · 有变化才提醒' : ''}
        </small>
        {r.skillId && <small>{skillName ? `按技能《${skillName}》执行` : skillName === null ? '指定的技能已归档' : '按指定技能执行'}</small>}
        {r.source && <small className="routine-source">{sourceLine(r.source)}</small>}
        {delivery && (
          <small className={deliveryFailed(delivery) ? 'panel-row-warning' : undefined}>
            上次结果：{deliveryLabel(delivery)}
          </small>
        )}
        {r.lastError && (
          <small className="panel-row-warning">
            {runLabel === '等待可用预算'
              ? '预算暂不可用，调整预算后恢复此计划'
              : r.lastError.startsWith(ROUTINE_ENDED_PREFIX)
                ? `${r.lastError}；修改截止日期后可以恢复`
                : '上次运行未完成，可在工作记录中查看'}
          </small>
        )}
      </button>
      {!onceStarted && (
        <button
          className="switch"
          role="switch"
          aria-checked={!r.paused}
          aria-label={`${r.paused ? '恢复' : '暂停'} ${r.name}`}
          disabled={disabled}
          onClick={onToggle}
        />
      )}
    </div>
  );
}

/** A draft from a result card names the result it repeats; the form lets the user pick the material mode. */
export type RoutineDraft = {
  name: string;
  prompt: string;
  source?: { taskId: string; title: string; createdAt: string; snapshotNotes: number };
};
const MATERIALS_LABELS: Record<RoutineMaterials, string> = { snapshot: '固定当时的资料快照', latest: '每次读取最新资料' };
function sourceLine(source: RoutineSource) {
  return `基于成果《${source.title}》 · ${MATERIALS_LABELS[source.materials]}`;
}
type BotDetailsProps = {
  bot: BotDefinition;
  tasks: TaskRecord[];
  onClose: () => void;
  onEdit?: () => void;
  onOpenTask?: (id: string) => void;
  routineDraft?: RoutineDraft;
  /** The tab the header asked for; the panel keeps its own choice when none is given. */
  tab?: DetailsTab;
  onTabChange?: (tab: DetailsTab) => void;
};
export type DetailsTab = 'Details' | 'Library' | 'Computer';

export function BotDetails(props: BotDetailsProps) {
  const { bot, tasks, onClose, onOpenTask, routineDraft } = props;
  const [ownTab, setOwnTab] = useState<DetailsTab>('Details');
  const tab = props.tab ?? ownTab;
  const setTab = (value: DetailsTab) => (props.onTabChange ?? setOwnTab)(value);
  const [capabilities, setCapabilities] = useState<BotCapabilities>();
  const [webSearchStatus, setWebSearchStatus] = useState<'configured' | 'unconfigured'>('unconfigured');
  const [data, setData] = useState<Details>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // A draft from a chat result opens the form already filled; the parent remounts this panel for each new draft.
  const [addingRoutine, setAddingRoutine] = useState(Boolean(routineDraft));
  const [routineName, setRoutineName] = useState(routineDraft?.name ?? '');
  const [prompt, setPrompt] = useState(routineDraft?.prompt ?? '');
  const [source, setSource] = useState<RoutineSource | undefined>(
    routineDraft?.source ? { taskId: routineDraft.source.taskId, title: routineDraft.source.title, materials: 'snapshot' } : undefined,
  );
  // The result's time and snapshot size are known only for the draft the form opened with, not for a saved plan.
  const [draftSource, setDraftSource] = useState(routineDraft?.source);
  const [interval, setIntervalMinutes] = useState(1440);
  const [editingRoutine, setEditingRoutine] = useState<Routine>();
  const [scheduleMode, setScheduleMode] = useState<'interval' | 'daily' | 'workdays' | 'weekly' | 'once'>('daily');
  const [scheduleTime, setScheduleTime] = useState('09:00');
  const [weekdays, setWeekdays] = useState<number[]>([1]);
  const [onceAt, setOnceAt] = useState('');
  const [until, setUntil] = useState('');
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [planSkill, setPlanSkill] = useState('');
  // undefined until read; a failed read must not make a plan's skill look archived.
  const [skills, setSkills] = useState<Skill[]>();
  const loadSkills = useCallback(() => {
    api<{ skills: Skill[] }>('/api/skills').then(result => setSkills(result.skills), () => setSkills(undefined));
  }, []);
  useEffect(loadSkills, [bot.botId, loadSkills]);
  const routineIntent = useRef<{ signature: string; id: string } | undefined>(undefined);
  const currentBot = useRef(bot.botId);
  currentBot.current = bot.botId;
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    setData(undefined);
    setError('');

    const refreshDetails = () => {
      api<Details>(`/api/bots/${bot.botId}/details`)
        .then(value => {
          if (active) {
            setData(value);
            setError(previous => (isConnectionError(previous) ? '' : previous));
          }
        })
        .catch(e => {
          if (active) setError(e.message);
        });
      api<BotCapabilities>(`/api/bots/${bot.botId}/capabilities`)
        .then(value => {
          if (active) setCapabilities(value);
        })
        .catch(() => {});
      api<{ webSearch?: 'configured' | 'unconfigured' }>('/api/status')
        .then(value => {
          if (active && value.webSearch) setWebSearchStatus(value.webSearch);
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
      if (timer) window.clearInterval(timer);
      unsubscribe();
    };
  }, [bot.botId]);
  useEffect(() => {
    void refresh().catch(e => setError(e.message));
  }, [tasks.length, tasks.map(task => `${task.taskId}:${task.status}`).join(',')]);
  async function mutate(action: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    const id = bot.botId;
    const value = await api<Details>(`/api/bots/${id}/details`);
    if (currentBot.current === id) setData(value);
    const caps = await api<BotCapabilities>(`/api/bots/${id}/capabilities`);
    if (currentBot.current === id) setCapabilities(caps);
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
  function requestId(ref: typeof routineIntent, signature: string) {
    if (ref.current?.signature !== signature) ref.current = { signature, id: newRequestId() };
    return ref.current.id;
  }
  function openRoutine(r?: Routine) {
    // Skills may have been added or archived in Settings since the panel opened.
    loadSkills();
    setError('');
    setEditingRoutine(r);
    setAddingRoutine(true);
    setRoutineName(r?.name ?? '');
    setPrompt(r?.prompt ?? '');
    setSource(r?.source);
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
    setScheduleMode(calendarMode ?? (schedule?.kind === 'once' ? 'once' : r ? 'interval' : 'daily'));
    setIntervalMinutes(schedule?.kind === 'interval' ? schedule.intervalMinutes : (r?.intervalMinutes ?? 1440));
    setScheduleTime(schedule?.kind === 'calendar' ? schedule.times.join(', ') : '09:00');
    setWeekdays(schedule?.kind === 'calendar' ? schedule.weekdays : [1]);
    setOnceAt(schedule?.kind === 'once' ? new Date(new Date(schedule.at).getTime() + 8 * 3600000).toISOString().slice(0, 16) : '');
    setUntil(r?.until ?? '');
    setOnlyChanges(r?.notifyOnlyOnChange === true);
    setPlanSkill(r?.skillId ?? '');
  }
  function routineSchedule(): Schedule {
    if (scheduleMode === 'interval') return { kind: 'interval', intervalMinutes: interval };
    if (scheduleMode === 'once') {
      if (!onceAt) throw new Error('请选择一次性执行时间');
      return { kind: 'once', at: new Date(`${onceAt}:00+08:00`).toISOString() };
    }
    const times = scheduleTime.split(/[,，、\s]+/).filter(Boolean);
    if (!times.length || times.some(value => !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)))
      throw new Error('执行时间使用 HH:mm，多次执行用逗号分隔');
    const days = scheduleMode === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : scheduleMode === 'workdays' ? [1, 2, 3, 4, 5] : weekdays;
    if (!days.length) throw new Error('至少选择一周中的一天');
    return { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: days, times };
  }
  const active = bot.status === 'active';
  const running = tasks.filter(task => ['queued', 'running'].includes(task.status)).length;
  function closeRoutine() {
    setAddingRoutine(false);
    setEditingRoutine(undefined);
    setError('');
  }
  function deleteRoutine(r: Routine) {
    void mutate(async () => {
      await api(`/api/bots/${bot.botId}/routines/${r.id}`, { expectedRevision: r.revision ?? 1 }, 'DELETE');
      closeRoutine();
      await refresh();
    });
  }
  const errorBox = error && (
    <div className="details-error" role="alert">
      {error}
      <button onClick={() => void mutate(refresh)}>重新加载</button>
    </div>
  );
  // Editing a plan replaces the panel, as in Grok Bot: the panel itself holds no forms.
  if (addingRoutine) {
    const lastTask = editingRoutine?.lastTaskId ? tasks.find(task => task.taskId === editingRoutine.lastTaskId) : undefined;
    return (
      <aside className="bot-details" aria-label={`${bot.name} 的例行任务`}>
        <div className="panel-top">
          <button className="panel-round" aria-label="返回概览" onClick={closeRoutine}><Icon name="back"/></button>
          <strong className="panel-top-title">{editingRoutine ? '编辑例行任务' : '添加例行任务'}</strong>
          <button className="panel-round" aria-label="关闭详情" onClick={onClose}><Icon name="close"/></button>
        </div>
        <div className="details-scroll">
          {errorBox}
          {editingRoutine?.lastTaskId && (
            <div className="routine-last-run">
              <span>最近运行</span>
              {lastTask && <TaskOutcome task={lastTask} />}
              <button disabled={!onOpenTask} onClick={() => onOpenTask?.(editingRoutine.lastTaskId!)}>
                查看运行结果
              </button>
            </div>
          )}
            <form
              className="details-form"
              onSubmit={e => {
                e.preventDefault();
                void mutate(async () => {
                  const released = editingRoutine?.source && !source;
                  const sourcePatch = source ? { source } : released ? { source: null } : {};
                  // A once-only plan has no end date; clearing the field on an edit removes the date.
                  const untilPatch = scheduleMode !== 'once' && until ? { until } : editingRoutine?.until ? { until: null } : {};
                  const body = {
                    name: routineName, prompt, schedule: routineSchedule(), ...sourcePatch, ...untilPatch,
                    notifyOnlyOnChange: scheduleMode !== 'once' && onlyChanges,
                    ...(planSkill ? { skillId: planSkill } : editingRoutine?.skillId ? { skillId: null } : {}),
                  };
                  if (editingRoutine) {
                    await api(
                      `/api/bots/${bot.botId}/routines/${editingRoutine.id}`,
                      { expectedRevision: editingRoutine.revision ?? 1, patch: body },
                      'PATCH',
                    );
                  } else {
                    await api(`/api/bots/${bot.botId}/routines`, {
                      ...body,
                      requestId: requestId(routineIntent, JSON.stringify(body)),
                    });
                  }
                  routineIntent.current = undefined;
                  setAddingRoutine(false);
                  setEditingRoutine(undefined);
                  setRoutineName('');
                  setPrompt('');
                  setSource(undefined);
                  setDraftSource(undefined);
                  await refresh();
                });
              }}
            >
              <label>
                名称
                <input value={routineName} maxLength={60} required onChange={e => setRoutineName(e.target.value)} />
              </label>
              <label>
                任务内容
                <textarea value={prompt} maxLength={8000} required onChange={e => setPrompt(e.target.value)} />
              </label>
              <label>
                执行计划
                <select value={scheduleMode} onChange={e => setScheduleMode(e.target.value as typeof scheduleMode)}>
                  <option value="daily">每天</option>
                  <option value="workdays">工作日（周一至周五）</option>
                  <option value="weekly">每周指定日期</option>
                  <option value="interval">固定间隔</option>
                  <option value="once">仅执行一次</option>
                </select>
              </label>
              {scheduleMode === 'interval' ? (
                <label>
                  执行间隔（分钟）
                  <input
                    type="number"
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
                  <input type="datetime-local" value={onceAt} required onChange={e => setOnceAt(e.target.value)} />
                </label>
              ) : (
                <>
                  <label>
                    执行时间（上海，可用逗号分隔）
                    <input value={scheduleTime} placeholder="09:00, 18:00" required onChange={e => setScheduleTime(e.target.value)} />
                  </label>
                  {scheduleMode === 'weekly' && (
                    <fieldset className="routine-weekdays">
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
              {((skills?.length ?? 0) > 0 || planSkill) && (
                <label>
                  按技能执行（可选）
                  <select value={planSkill} onChange={e => setPlanSkill(e.target.value)}>
                    <option value="">不指定</option>
                    {skills?.map(skill => <option key={skill.skillId} value={skill.skillId}>{skill.name}</option>)}
                    {planSkill && skills && !skills.some(skill => skill.skillId === planSkill) && (
                      <option value={planSkill}>已归档的技能</option>
                    )}
                    {planSkill && !skills && <option value={planSkill}>当前技能</option>}
                  </select>
                </label>
              )}
              {scheduleMode !== 'once' && (
                <label className="routine-only-changes">
                  <input type="checkbox" checked={onlyChanges} onChange={e => setOnlyChanges(e.target.checked)} />
                  只在结果有变化时提醒我（没有变化的结果仍会保存在聊天里）
                </label>
              )}
              {scheduleMode !== 'once' && (
                <label>
                  截止日期（可选，含当天，上海时间）
                  <input type="date" value={until} onChange={e => setUntil(e.target.value)} />
                </label>
              )}
              {source && (
                <fieldset className="routine-source-choice">
                  <legend>
                    基于成果《{source.title}》{draftSource && `（${date(draftSource.createdAt)} 的回复）`}
                  </legend>
                  <label>
                    <input
                      type="radio"
                      name="routine-materials"
                      checked={source.materials === 'snapshot'}
                      onChange={() => setSource({ ...source, materials: 'snapshot' })}
                    />
                    {draftSource ? `固定当时的 ${draftSource.snapshotNotes} 篇资料快照` : '固定当时的资料快照'}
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
                  {editingRoutine?.source && (
                    <button type="button" className="routine-source-release" disabled={busy} onClick={() => setSource(undefined)}>
                      解除绑定，改为按当时的聊天执行
                    </button>
                  )}
                </fieldset>
              )}
              <p className="details-caption">{ROUTINES_RUN_HERE}</p>
              <div className="routine-form-actions">
                <button className="details-primary" disabled={busy}>
                  {editingRoutine ? '保存例行任务' : '添加例行任务'}
                </button>
                <button type="button" disabled={busy} onClick={closeRoutine}>
                  取消
                </button>
                {editingRoutine && (
                  <button type="button" className="routine-delete" disabled={busy} onClick={() => deleteRoutine(editingRoutine)}>
                    删除这个例行任务
                  </button>
                )}
              </div>
            </form>
        </div>
      </aside>
    );
  }
  return (
    <aside className="bot-details" aria-label={`${bot.name} 的详情`}>
      <div className="panel-top">
        <button className="panel-round" aria-label="编辑助手" disabled={!active || !props.onEdit} onClick={props.onEdit}>
          <Icon name="pen"/>
        </button>
        <button className="panel-round" aria-label="关闭详情" onClick={onClose}><Icon name="close"/></button>
      </div>
      <div className="details-scroll">
        <section className="panel-profile">
          <div className="details-avatar" style={{ background: bot.color }}><Icon name="spark" /></div>
          <strong className="panel-name">{bot.name}</strong>
          <span className="panel-role">
            {bot.isMain ? '主助手' : '专业助手'}
            {bot.status !== 'active' && ` · ${bot.status === 'archived' ? '已归档' : '正在归档'}`}
          </span>
          <p className="panel-purpose" title={bot.purpose}>{bot.purpose}</p>
        </section>
        <nav className="panel-tabs" aria-label="助手详情">
          {(['Details', 'Library', 'Computer'] as const).map(value => (
            <button key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>
              {TAB_LABELS[value]}
            </button>
          ))}
        </nav>
        {errorBox}
        {tab === 'Details' && (
          <>
            <section className="panel-group">
              <div className="panel-group-heading">
                <h3>例行任务</h3>
                <button aria-label="添加例行任务" disabled={!active || busy} onClick={() => openRoutine()}>
                  <Icon name="plus"/>
                </button>
              </div>
              <div className="panel-card">
                {!data ? (
                  <p className="details-empty">正在加载…</p>
                ) : data.routines.length === 0 ? (
                  <p className="details-empty">还没有例行任务。点 + 添加，或在聊天里说“每天 9 点……”。</p>
                ) : (
                  data.routines.map(r => (
                    <RoutineEntry
                      key={r.id}
                      routine={r}
                      lastTask={tasks.find(task => task.taskId === r.lastTaskId)}
                      delivery={r.lastTaskId ? data.deliveries?.[r.lastTaskId] : undefined}
                      skillName={skills ? skills.find(skill => skill.skillId === r.skillId)?.name ?? null : undefined}
                      disabled={busy || !active}
                      onToggle={() =>
                        void mutate(async () => {
                          await api(`/api/bots/${bot.botId}/routines/${r.id}/state`, { paused: !r.paused });
                          await refresh();
                        })
                      }
                      onEdit={() => openRoutine(r)}
                    />
                  ))
                )}
              </div>
              {data && data.routines.length > 0 && <p className="details-caption routines-run-here">{ROUTINES_RUN_HERE}</p>}
            </section>
            <section className="panel-group">
              <h3>能力</h3>
              <div className="panel-card">
                <div className="panel-row">
                  <span className="panel-row-main">
                    <span className="panel-row-title">允许读取公开网页</span>
                    <small>打开消息里的链接</small>
                  </span>
                  <button
                    className="switch"
                    role="switch"
                    aria-checked={capabilities?.web ?? false}
                    aria-label="允许读取公开网页"
                    disabled={!active || busy || !capabilities}
                    onClick={() => void toggleWebCapability()}
                  />
                </div>
                {capabilityList({ web: capabilities?.web ?? false, webSearch: webSearchStatus, isMain: bot.isMain }).map(item => (
                  <div className="panel-row" key={item.label}>
                    <span className="panel-row-main">
                      <span className="panel-row-title">{item.label}</span>
                      <small>{item.note}</small>
                    </span>
                    <span className={`capability-state ${item.state}`}>{CAPABILITY_STATE_LABELS[item.state]}</span>
                  </div>
                ))}
                <p className="panel-card-note">{bot.isMain ? MAIN_ROLE : SPECIALIST_ROLE}</p>
              </div>
            </section>
            <BotSkills botId={bot.botId} disabled={!active || busy} />
            <BotConnectors botId={bot.botId} disabled={!active || busy} />
          <MemorySection
            memories={data?.memories ?? []}
            disabled={!active || busy || !data}
            onAdd={content =>
              mutate(async () => {
                await api(`/api/bots/${bot.botId}/memories`, { content, requestId: newRequestId() });
                await refresh();
              })
            }
            onEdit={(memory, content) =>
              mutate(async () => {
                await api(`/api/bots/${bot.botId}/memories/${memory.id}`, { expectedRevision: memory.revision, content }, 'PATCH');
                await refresh();
              })
            }
            onDelete={memory =>
              mutate(async () => {
                await api(`/api/bots/${bot.botId}/memories/${memory.id}`, {}, 'DELETE');
                await refresh();
              })
            }
          />
          </>
        )}
        {tab === 'Library' && <LibraryPanel botId={bot.botId} entries={data?.library} active={active} onRefresh={refresh} />}
        {tab === 'Computer' && (
          <section className="panel-group">
            <div className="panel-card panel-computer">
              <span className="panel-computer-art" aria-hidden="true">
                <Icon name="spark" />
                <span className={`panel-computer-dot ${data?.computer.connected ? 'on' : ''}`} />
              </span>
              <strong>{computerState(data, running)}</strong>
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
      </div>
    </aside>
  );
}

// Reports only what the host knows: whether its environment is connected and this assistant's queued or running tasks.
function computerState(data: Details | undefined, running: number): string {
  if (!data) return '正在读取…';
  if (!data.computer.connected) return '运行环境未连接';
  return running ? `正在处理 ${running} 件事` : '空闲，随时可以开始';
}
