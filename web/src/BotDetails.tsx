import { newRequestId } from './request-id';
import { useEffect, useRef, useState } from 'react';
import type { BotCapabilities, BotDefinition, BotMemory, RoutineMaterials, RoutineSource, TaskRecord } from '../../src/contracts/domain';
import { api } from './api';
import './details.css';
import { CAPABILITY_STATE_LABELS, capabilityList } from './capability-view';
import { isConnectionError } from './ErrorBanner';
import { eventsTouch, subscribeProductEvents } from './events';
import { Icon } from './icons';
import { LibraryPanel, type LibraryEntry } from './LibraryPanel';
import { MemorySection } from './MemorySection';
import { TaskArtifacts } from './TaskArtifacts';
import { ComputerPanel } from './ComputerStatus';
import { ModelUsageBadge } from './ModelUsage';
import { TaskOutcome, RoutineExecution, routineRunLabel, taskOutcome, friendlyTaskError, taskDisplayPrompt } from './task-outcome';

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
};
type Details = {
  routines: Routine[];
  library: LibraryEntry[];
  memories?: BotMemory[];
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
type DeviceStatus = { localAuthorization: boolean; requiresPairing: boolean };
type Invite = { enabled: boolean; pairingCode?: string; urls?: string[]; message?: string };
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

const TAB_LABELS = { Details: '概览', Library: '资料', Computer: '运行设备' } as const;
const MAIN_ROLE = '接收你的目标，可以把明确的子任务交给专业助手，并汇总结果。';
// Matches the handoff contract: a child task gets the goal and a Library snapshot, never the main chat.
const SPECIALIST_ROLE = '专注于自己的职责。主助手交办时，它只看到那次的目标和资料，不读你和主助手的聊天。';

type RoutineEntryProps = {
  routine: Routine;
  lastTask?: TaskRecord;
  disabled: boolean;
  onToggle: () => void;
  onOpenTask?: (id: string) => void;
  onEdit: () => void;
  onDelete: () => void;
};

export function RoutineEntry({ routine: r, lastTask, disabled, onToggle, onOpenTask, onEdit, onDelete }: RoutineEntryProps) {
  const runLabel = routineRunLabel(r, lastTask);
  const onceStarted = r.schedule?.kind === 'once' && Boolean(lastTask);
  return (
    <article className="details-entry">
      <div className="details-entry-heading">
        <strong>{r.name}</strong>
        {!onceStarted && (
          <button disabled={disabled} onClick={onToggle}>
            {r.paused ? '恢复' : '暂停'}
          </button>
        )}
      </div>
      <p>{r.prompt}</p>
      {r.source && <p className="routine-source">{sourceLine(r.source)}</p>}
      <small>
        {scheduleLabel(r)} · {runLabel || `下次 ${date(r.nextRunAt)}`}
      </small>
      {r.lastTaskId && (
        <div className="routine-last-run">
          <span>最近运行</span>
          {lastTask && <TaskOutcome task={lastTask} />}
          <button disabled={!onOpenTask} onClick={() => onOpenTask?.(r.lastTaskId!)}>
            查看运行结果
          </button>
        </div>
      )}
      {r.lastError && (
        <p className="details-error">
          {runLabel === '等待可用预算' ? '预算暂不可用，调整预算后恢复此计划。' : '上次运行未完成，可在工作记录中查看回复状态。'}
        </p>
      )}
      <div className="routine-entry-actions">
        <button disabled={disabled} onClick={onEdit}>
          编辑
        </button>
        <button disabled={disabled} onClick={onDelete}>
          删除
        </button>
      </div>
    </article>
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
  onUpdated: (bot: BotDefinition) => void;
  onRetry?: (id: string) => void;
  retryingTaskId?: string;
  onOpenTask?: (id: string) => void;
  routineDraft?: RoutineDraft;
  initialTab?: DetailsTab;
};
export type DetailsTab = 'Details' | 'Library' | 'Computer';

export function BotDetails(props: BotDetailsProps) {
  const { bot, tasks, onClose, onUpdated, onRetry, retryingTaskId, onOpenTask, routineDraft } = props;
  const [deviceStatus, setDeviceStatus] = useState<DeviceStatus>();
  const [invite, setInvite] = useState<Invite>();
  const [inviteMessage, setInviteMessage] = useState('');
  const advancedRef = useRef<HTMLElement>(null);
  const [tab, setTab] = useState<DetailsTab>(props.initialTab ?? 'Details');
  const [capabilities, setCapabilities] = useState<BotCapabilities>();
  const [webSearchStatus, setWebSearchStatus] = useState<'configured' | 'unconfigured'>('unconfigured');
  const [data, setData] = useState<Details>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(bot.name);
  const [purpose, setPurpose] = useState(bot.purpose);
  const [editing, setEditing] = useState(false);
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
  const routineIntent = useRef<{ signature: string; id: string } | undefined>(undefined);
  const currentBot = useRef(bot.botId);
  currentBot.current = bot.botId;
  useEffect(() => {
    setName(bot.name);
    setPurpose(bot.purpose);
  }, [bot.botId, bot.name, bot.purpose]);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    setData(undefined);
    setError('');
    setEditing(false);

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
  useEffect(() => {
    if (tab === 'Computer')
      void api<DeviceStatus>('/api/devices/status')
        .then(setDeviceStatus)
        .catch(e => setInviteMessage(`设备邀请仅可在运行主机的本地浏览器中管理：${e.message}`));
  }, [tab]);
  useEffect(() => {
    if (editing) advancedRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [editing]);
  async function copyInvite(value: string, label: string) {
    if (!navigator.clipboard?.writeText) {
      setInviteMessage(`当前浏览器无法自动复制，请长按或选中${label}手动复制。`);
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setInviteMessage(`${label}已复制`);
    } catch {
      setInviteMessage(`复制未完成，请长按或选中${label}手动复制。`);
    }
  }
  async function createInvite() {
    setInviteMessage('');
    const response = await fetch('/api/devices/invite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const value = await response.json();
    if (!response.ok)
      throw new Error(
        response.status === 401 || response.status === 403
          ? '只能在运行主机上通过 localhost 或 127.0.0.1 生成设备邀请。请回到本机浏览器。'
          : (value.error ?? '无法生成设备邀请'),
      );
    setInvite(value);
  }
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
  async function patch(patchValue: Partial<BotDefinition>) {
    onUpdated(
      await api<BotDefinition>(`/api/bots/${bot.botId}`, { expectedProfileVersion: bot.profileVersion, patch: patchValue }, 'PATCH'),
    );
  }
  function requestId(ref: typeof routineIntent, signature: string) {
    if (ref.current?.signature !== signature) ref.current = { signature, id: newRequestId() };
    return ref.current.id;
  }
  function openRoutine(r?: Routine) {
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
  return (
    <aside className="bot-details" aria-label={`${bot.name} 的详情`}>
      <div className="details-top">
        <strong>助手详情</strong>
        <button aria-label="关闭详情" onClick={onClose}>
          ×
        </button>
      </div>
      <section className="details-profile-header">
        <div className="details-avatar" style={{ background: bot.color }}>
          <Icon name="spark" />
        </div>
        <button
          className="details-name"
          disabled={!active || busy}
          onClick={() => {
            setTab('Details');
            setEditing(true);
          }}
        >
          {bot.name} <Icon name="pen" />
        </button>
        <div className="details-bot-label">{bot.isMain ? '主助手' : '专业助手'}</div>
        <p className="details-role">{bot.isMain ? MAIN_ROLE : SPECIALIST_ROLE}</p>
        <p title={bot.purpose}>{bot.purpose}</p>
        <span className="details-state">{bot.status === 'archived' ? '已归档' : bot.status === 'archiving' ? '正在归档' : '已启用'}</span>
      </section>
      <nav className="details-tabs" aria-label="助手详情">
        {(['Details', 'Library', 'Computer'] as const).map(value => (
          <button key={value} aria-pressed={tab === value} className={tab === value ? 'selected' : ''} onClick={() => setTab(value)}>
            {TAB_LABELS[value]}
          </button>
        ))}
      </nav>
      <div className="details-scroll">
        {error && (
          <div className="details-error" role="alert">
            {error}
            <button onClick={() => void mutate(refresh)}>重新加载</button>
          </div>
        )}
        {tab === 'Details' && (
          <>
            <section className="details-section">
              <div className="details-section-heading">
                <h3>
                  例行任务 <span>{data?.routines.length ?? '–'}</span>
                </h3>
                <button
                  aria-label="添加例行任务"
                  disabled={!active || busy}
                  onClick={() => {
                    if (addingRoutine) setAddingRoutine(false);
                    else openRoutine();
                  }}
                >
                  ＋
                </button>
              </div>
              <p className="details-caption">定时执行，按上海时间安排。</p>
              {addingRoutine && (
                <form
                  className="details-form"
                  onSubmit={e => {
                    e.preventDefault();
                    void mutate(async () => {
                      const released = editingRoutine?.source && !source;
                      const sourcePatch = source ? { source } : released ? { source: null } : {};
                      const body = { name: routineName, prompt, schedule: routineSchedule(), ...sourcePatch };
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
                  <p className="details-caption">结果会发回这个聊天。电脑睡眠或关机时不会运行。</p>
                  <div className="routine-form-actions">
                    <button className="details-primary" disabled={busy}>
                      {editingRoutine ? '保存例行任务' : '添加例行任务'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setAddingRoutine(false);
                        setEditingRoutine(undefined);
                        setError('');
                      }}
                    >
                      取消
                    </button>
                  </div>
                </form>
              )}

              {!data && <p className="details-empty">正在加载…</p>}
              {data?.routines.length === 0 && <p className="details-empty">还没有例行任务</p>}
              {data?.routines.map(r => (
                <RoutineEntry
                  key={r.id}
                  routine={r}
                  lastTask={tasks.find(task => task.taskId === r.lastTaskId)}
                  disabled={busy || !active}
                  onToggle={() =>
                    void mutate(async () => {
                      await api(`/api/bots/${bot.botId}/routines/${r.id}/state`, { paused: !r.paused });
                      await refresh();
                    })
                  }
                  onOpenTask={onOpenTask}
                  onEdit={() => openRoutine(r)}
                  onDelete={() =>
                    void mutate(async () => {
                      await api(`/api/bots/${bot.botId}/routines/${r.id}`, { expectedRevision: r.revision ?? 1 }, 'DELETE');
                      if (editingRoutine?.id === r.id) {
                        setAddingRoutine(false);
                        setEditingRoutine(undefined);
                      }
                      await refresh();
                    })
                  }
                />
              ))}
            </section>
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
            <section className="details-section">
              <div className="details-section-heading">
                <h3>能力</h3>
              </div>
              <div className="capability-item">
                <label className="capability-toggle">
                  <input
                    type="checkbox"
                    checked={capabilities?.web ?? false}
                    disabled={!active || busy || !capabilities}
                    onChange={() => void toggleWebCapability()}
                  />
                  <span>允许读取公开网页</span>
                </label>
              </div>
              <ul className="capability-list">
                {capabilityList({ web: capabilities?.web ?? false, webSearch: webSearchStatus, isMain: bot.isMain }).map(item => (
                  <li key={item.label}>
                    <span className="capability-label">{item.label}</span>
                    <span className={`capability-state ${item.state}`}>{CAPABILITY_STATE_LABELS[item.state]}</span>
                    <small>{item.note}</small>
                  </li>
                ))}
              </ul>
            </section>
            <section className="details-section">
              <div className="details-section-heading">
                <h3>
                  工作记录 <span>{tasks.length}</span>
                </h3>
              </div>
              {tasks.length === 0 ? (
                <p className="details-empty">交代一件事，这里会记录进展。</p>
              ) : (
                [...tasks].reverse().map(t => (
                  <article className="details-entry" key={t.taskId}>
                    <div className="details-entry-heading">
                      <TaskOutcome task={t} />
                      <small>{date(t.createdAt)}</small>
                    </div>
                    <RoutineExecution task={t} />
                    {t.origin === 'delegation' && <small className="delegated-task-label">来自主助手的任务</small>}
                    <p>{taskDisplayPrompt(t)}</p>
                    <ModelUsageBadge usage={t.modelUsage} />
                    <TaskArtifacts task={t} />
                    <small>{taskOutcome(t).reply !== 'failed' ? t.phase : ''}</small>
                    {friendlyTaskError(t) && <p className="reply-error">{friendlyTaskError(t)}</p>}
                    {taskOutcome(t).canRetry && onRetry && (
                      <button className="retry-reply-button" disabled={Boolean(retryingTaskId)} onClick={() => onRetry(t.taskId)}>
                        {retryingTaskId === t.taskId ? '正在请求重试…' : '重试聊天回复'}
                      </button>
                    )}
                    {['queued', 'running'].includes(t.status) && (
                      <button
                        disabled={busy || t.cancellationPending}
                        onClick={() =>
                          void mutate(async () => {
                            await api(`/api/tasks/${t.taskId}/cancel`, {});
                            onUpdated(bot);
                          })
                        }
                      >
                        {t.cancellationPending ? '正在取消…' : '取消任务'}
                      </button>
                    )}
                  </article>
                ))
              )}
            </section>
            <section className="details-section details-advanced" ref={advancedRef}>
              <div className="details-section-heading">
                <h3>助手设置</h3>
                <button className="details-advanced-toggle" onClick={() => setEditing(!editing)} disabled={!active || busy}>
                  {editing ? '收起' : '编辑'}
                </button>
              </div>
              {editing && (
                <form
                  className="details-form"
                  onSubmit={e => {
                    e.preventDefault();
                    void mutate(async () => {
                      await patch({ name, purpose });
                      setEditing(false);
                    });
                  }}
                >
                  <label>
                    名字
                    <input value={name} maxLength={60} onChange={e => setName(e.target.value)} required disabled={busy} />
                  </label>
                  <label>
                    职责
                    <textarea value={purpose} maxLength={2000} onChange={e => setPurpose(e.target.value)} required disabled={busy} />
                  </label>
                  <p className="details-caption">新任务使用新的职责，正在执行的任务保留原版本。</p>
                  <button className="details-primary" disabled={busy}>
                    保存修改
                  </button>
                </form>
              )}
              <div className="details-actions">
                {active && (
                  <>
                    <button disabled={busy} onClick={() => void mutate(() => patch({ pinned: !bot.pinned }))}>
                      {bot.pinned ? '取消置顶' : '置顶'}
                    </button>
                    <button disabled={busy} onClick={() => void mutate(() => patch({ hidden: !bot.hidden }))}>
                      {bot.hidden ? '显示' : '隐藏'}
                    </button>
                  </>
                )}
                {!bot.isMain && (
                  <button
                    disabled={busy || bot.status === 'archiving'}
                    onClick={() =>
                      void mutate(async () => {
                        onUpdated(
                          await api<BotDefinition>(`/api/bots/${bot.botId}/${bot.status === 'archived' ? 'restore' : 'archive'}`, {}),
                        );
                      })
                    }
                  >
                    {bot.status === 'archived' ? '恢复' : '归档'}
                  </button>
                )}
              </div>
              {!bot.isMain && <p className="details-caption">归档会取消当前任务并停止接收新任务，聊天记录保留。</p>}
            </section>
          </>
        )}
        {tab === 'Library' && <LibraryPanel botId={bot.botId} entries={data?.library} active={active} onRefresh={refresh} />}
        {tab === 'Computer' && (
          <section className="details-section">
            <h3>本机执行</h3>
            <ComputerPanel />
          </section>
        )}
        {tab === 'Computer' && (
          <section className="details-section">
            <h3>运行设备</h3>
            {!data ? (
              <p className="details-empty">正在加载…</p>
            ) : (
              <>
                <div className="details-computer-icon" aria-hidden="true">
                  ▱
                </div>
                <h2>{data.computer.deviceLabel}</h2>
                <p className="details-caption">{data.computer.hostLabel}</p>
                <p className="details-connection">{data.computer.connected ? '本机运行环境已连接' : '运行环境未连接'}</p>
                <dl className="details-computer-facts">
                  <dt>环境</dt>
                  <dd>{data.computer.environment ?? '默认'}</dd>
                  <dt>保存方式</dt>
                  <dd>{data.computer.persistent ? '本机持久保存' : '临时运行'}</dd>
                  <dt>可用能力</dt>
                  <dd>{data.computer.capabilities.length ? data.computer.capabilities.join(' · ') : '暂无可用能力'}</dd>
                </dl>
                <p className="details-caption">这是 Dailybot 当前所在的运行主机。Bot 只能在这台电脑上运行命令，不能控制其他电脑。</p>
                <div className="details-device-invite">
                  <h3>连接另一台设备</h3>
                  <p className="details-caption">在同一局域网的手机或电脑上打开地址，使用配对码访问这个工作台。</p>
                  {data.computer.accessMode === 'paired-lan' && deviceStatus?.localAuthorization ? (
                    <button className="details-primary" disabled={busy} onClick={() => void mutate(createInvite)}>
                      显示设备邀请
                    </button>
                  ) : (
                    <p className="details-caption">
                      {data.computer.accessMode === 'paired-lan'
                        ? '邀请只能在运行主机的本地浏览器中生成。'
                        : '当前仅开放本机访问，尚未启用局域网设备配对。'}
                    </p>
                  )}
                  {invite &&
                    (invite.enabled ? (
                      <div className="details-invite-result">
                        <label>
                          设备配对码<strong>{invite.pairingCode}</strong>
                        </label>
                        {invite.urls?.map(url => (
                          <div key={url}>
                            <a href={url} target="_blank" rel="noreferrer">
                              {url}
                            </a>
                            <button
                              onClick={() =>
                                void mutate(async () => {
                                  await copyInvite(url, '地址');
                                })
                              }
                            >
                              复制地址
                            </button>
                          </div>
                        ))}
                        <button
                          onClick={() =>
                            void mutate(async () => {
                              await copyInvite(invite.pairingCode ?? '', '配对码');
                            })
                          }
                        >
                          复制配对码
                        </button>
                      </div>
                    ) : (
                      <p className="details-caption">{invite.message}</p>
                    ))}
                  {inviteMessage && (
                    <p className="details-caption" role="status">
                      {inviteMessage}
                    </p>
                  )}
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
