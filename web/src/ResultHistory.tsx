import { ResultPractice } from './ResultPractice';
import { pageFacts, pageNotices, pageVersionLabel, type PageFacts } from '../../src/contracts/page-facts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Deliverable, DeliveryComparison, DeliveryPeriod } from '../../src/contracts/deliverable';
import type { TaskRecord } from '../../src/contracts/domain';
import type { PageDetail } from '../../src/contracts/pages';
import { api, ApiError } from './api';
import { coalesced, subscribeProductEvents } from './events';
import { ResultChanges } from './ResultChanges';
import { canCheckMeeting } from '../../src/contracts/meeting-evidence';
import { MeetingEvidence } from './MeetingEvidence';
import { PeriodChanges, readDelivery, type Edition } from './PeriodChanges';
import { versionLabels } from './ResultsPanel';
import { shanghaiTime } from './shanghai-time';
import { SettingsButton } from './SettingsButton';
import { CopyResultButton } from './TaskArtifacts';

export type ResultHistoryDetail = {
  deliverable: Deliverable;
  versions: Deliverable[];
  facts?: PageFacts;
  response: string;
  period?: DeliveryPeriod;
  task?: TaskRecord;
  comparison?: { id: string; response: string };
};
export type HistoryBookmark = { result: Deliverable; compareWith: string };
type Props = {
  result: Deliverable;
  onBack: () => void;
  onOpen: (result: Deliverable) => void;
  onOpenPeriod?: (detail: PageDetail, bookmark: HistoryBookmark) => void;
  restorePrevious?: string;
  onChanged: () => void;
  onSchedule?: (task: TaskRecord, result: Deliverable) => void;
  /** Hydrated detail is displayed immediately; mounting still refreshes it from the host. */
  initialDetail?: ResultHistoryDetail;
};
const SCHEDULE_NOTE = '只打开计划草稿，保存后才执行；保存成果不会自动创建计划或目标。';
const PRIOR_PERIOD = 'prior-period';

export function ResultHistory(props: Props) {
  return <HistoryPage key={props.result.id} {...props} />;
}

function HistoryPage({ result, onBack, onOpen, onOpenPeriod, restorePrevious, onChanged, onSchedule, initialDetail }: Props) {
  const seed = initialDetail?.deliverable.id === result.id ? initialDetail : undefined;
  const [edition, setEdition] = useState(result);
  const selectedId = edition.id;
  const [detail, setDetail] = useState(seed);
  const [task, setTask] = useState(seed?.task);
  const [versionChoice, setVersionChoice] = useState<string>();
  const [periodView, setPeriodView] = useState<'closed' | 'checking' | 'open' | 'failed'>(restorePrevious ? 'open' : 'closed');
  const latestRead = useRef(0);
  const toggle = useRef<HTMLButtonElement>(null);
  const restoring = useRef(!!restorePrevious);
  const [before, setBefore] = useState(seed?.comparison);
  const [error, setError] = useState('');
  const [taskError, setTaskError] = useState('');
  const [comparisonError, setComparisonError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [librarySaved, setLibrarySaved] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const current = detail?.deliverable.id === selectedId ? detail : undefined;
  const selected = current?.deliverable;
  const period = current?.period;
  const comparisonId = versionChoice ?? selected?.previousId ?? '';
  const comparingPeriods = periodView !== 'closed' && !!period?.previous;
  const currentTask = task && task.taskId === selected?.taskId && task.botId === selected.botId ? task : undefined;

  useEffect(() => {
    if (!restoring.current || !current) return;
    restoring.current = false;
    if (!comparingPeriods) return;
    toggle.current?.focus({ preventScroll: true });
    toggle.current?.scrollIntoView({ block: 'start' });
  }, [current, comparingPeriods]);

  // A later edit or a restored result may change the previous period while both old pages remain readable.
  // Keep the selected edition fixed; only the host can resolve its current predecessor.
  const read = useCallback(async (reason: 'load' | 'compare' | 'refresh') => {
    const request = ++latestRead.current;
    if (reason === 'compare') setPeriodView('checking');
    try {
      const value = await api<ResultHistoryDetail>(`/api/deliverables/${encodeURIComponent(edition.id)}`);
      if (request !== latestRead.current) return;
      const item = value.deliverable;
      if (item.id !== edition.id || item.botId !== edition.botId || item.taskId !== edition.taskId
        || item.rootId !== edition.rootId || item.version !== edition.version || item.groupId !== edition.groupId) {
        throw new ApiError('成果版本不一致', 409);
      }
      setError('');
      setDetail(value);
      setPeriodView(view => !value.period?.previous ? 'closed' : view === 'checking' ? 'open' : view);
    } catch (e) {
      if (request !== latestRead.current) return;
      if (reason === 'load' || (e instanceof ApiError && [403, 404, 409].includes(e.status))) {
        setDetail(undefined);
        setError('没能读取成果，请重试。');
      } else {
        setPeriodView(view => view === 'closed' ? view : 'failed');
        if (reason === 'refresh') setError('没能核实最新成果，请重试。');
      }
    }
  }, [edition]);

  useEffect(() => {
    let active = true;
    setError('');
    setActionError('');
    void read('load');
    const refresh = coalesced(async () => { if (active) await read('refresh'); });
    let disconnected = false;
    const unsubscribe = subscribeProductEvents({
      onEvents(events) {
        if (events.some(e => e.botId === edition.botId && (
          e.type === 'message.recalled' || e.type === 'bot.updated'
          || (e.type === 'task.updated' && (e.data.deliverableId || e.data.status === 'succeeded'))
        ))) refresh();
      },
      onReset: refresh,
      onConnection(connected) {
        if (connected && disconnected) refresh();
        disconnected = !connected;
      },
    });
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      latestRead.current++;
      window.removeEventListener('focus', refresh);
      unsubscribe();
    };
  }, [edition.botId, read, attempt]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    setTaskError('');
    void api<TaskRecord>(`/api/tasks/${encodeURIComponent(selected.taskId)}`).then(value => {
      if (!active) return;
      if (value.taskId !== selected.taskId || value.botId !== selected.botId) throw new Error('来源任务不一致');
      setTask(value);
    }).catch(() => {
      if (!active) return;
      setTask(undefined);
      setTaskError('没能读取来源任务，暂时无法查看任务详情或按此成果创建计划。');
    });
    return () => { active = false; };
  }, [selected?.taskId, selected?.botId, attempt]);

  useEffect(() => {
    let active = true;
    setComparisonError('');
    if (comparisonId && !comparingPeriods) {
      void api<ResultHistoryDetail>(`/api/deliverables/${encodeURIComponent(comparisonId)}`).then(value => {
        if (active) setBefore({ id: comparisonId, response: value.response });
      }).catch(() => {
        if (!active) return;
        setBefore(undefined);
        setComparisonError('没能读取对比版本，请重试。');
      });
    }
    return () => { active = false; };
  }, [comparisonId, comparingPeriods, attempt]);

  const comparison = !comparingPeriods && comparisonId && before?.id === comparisonId ? before : undefined;
  const labels = versionLabels(detail?.versions ?? []);
  const notices = selected ? pageNotices(current?.facts ?? pageFacts(selected, currentTask)) : [];
  const group = Boolean(selected?.groupId || currentTask?.groupId);
  const privateActions = currentTask && !group && !currentTask.parentTaskId && !currentTask.messageRecalledAt;
  const status = selected?.savedByRoutine ? '计划自动保存' : selected?.excluded === false ? '已保存'
    : selected?.excluded ? '已取消保存，聊天与版本仍保留' : '候选';

  async function save(saved: boolean) {
    if (!current || busy) return;
    setBusy(true);
    setActionError('');
    try {
      const receipt = await api<{ deliverable: Deliverable; period?: DeliveryPeriod }>(
        `/api/tasks/${encodeURIComponent(current.deliverable.taskId)}/deliverable`, { saved },
      );
      latestRead.current++;
      setPeriodView('closed');
      setDetail({ ...current, deliverable: receipt.deliverable, period: receipt.period });
      onChanged();
    } catch {
      setActionError('成果保存状态未能更新，请重试。');
    } finally {
      setBusy(false);
    }
  }

  async function saveLibrary() {
    if (!selected || group || busy) return;
    setBusy(true);
    setActionError('');
    try {
      await api(`/api/bots/${encodeURIComponent(selected.botId)}/library/from-result`, { taskId: selected.taskId });
      setLibrarySaved(ids => [...ids, selected.id]);
      onChanged();
    } catch {
      setActionError('没能存入资料，请重试；过长的成果请从 Share 导出。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="task-panel" aria-labelledby="result-history-title">
      <button type="button" className="result-review-link" onClick={onBack}>返回成果</button>
      <h3 id="result-history-title">历史与管理</h3>
      <p className="results-note">{selected?.title ?? result.title}</p>
      {error && <p role="alert">{error}</p>}
      {!current && !error && <p role="status">正在读取成果…</p>}
      {current && selected && (
        <>
          <p className="results-note">
            {[pageVersionLabel(selected.version), ...notices, status, shanghaiTime(selected.createdAt)].join(' · ')}
          </p>
          <p className="results-note">
            来源：{currentTask?.botSnapshot.name ?? '正在读取来源助手…'}{group ? ' · 群聊' : ''}
          </p>
          {taskError && <p role="alert">{taskError}</p>}
          <div className="results-filters">
            <label>选择版本
              <select
                value={selectedId}
                disabled={busy}
                onChange={event => {
                  const next = current.versions.find(version => version.id === event.target.value);
                  if (!next) return;
                  latestRead.current++;
                  setEdition(next);
                  setPeriodView('closed');
                  setVersionChoice(undefined);
                  setBefore(undefined);
                }}
              >
                {current.versions.map(version => (
                  <option key={version.id} value={version.id}>{labels.get(version.id)}</option>
                ))}
              </select>
            </label>
            <SettingsButton type="button" onClick={() => onOpen(selected)}>
              {Number.isSafeInteger(selected.version) && selected.version > 0 ? `打开${pageVersionLabel(selected.version)}` : '打开此版本'}
            </SettingsButton>
            {(!period || current.versions.length > 1) && (
              <label>对比版本
                <select
                  value={comparingPeriods ? PRIOR_PERIOD : comparisonId}
                  onChange={event => {
                    const id = event.target.value;
                    if (id === PRIOR_PERIOD) void read('compare');
                    else { setPeriodView('closed'); setVersionChoice(id); }
                  }}
                >
                  <option value="">不对比</option>
                  {period?.previous && <option value={PRIOR_PERIOD}>上期交付</option>}
                  {current.versions.filter(version => version.id !== selectedId).map(version => (
                    <option key={version.id} value={version.id}>{labels.get(version.id)}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {period && (
            <div className="result-period">
              <span>计划 · {period.routineName} · {shanghaiTime(period.startedAt, true)}</span>
              {period.previous && (
                <button type="button" className="goal-compare-toggle" aria-expanded={comparingPeriods} ref={toggle}
                  onClick={() => comparingPeriods ? setPeriodView('closed') : void read('compare')}>
                  {comparingPeriods ? '收起对比' : '对比上期'}
                </button>
              )}
            </div>
          )}
          {comparingPeriods && periodView === 'checking' && <p role="status">正在核对上期交付…</p>}
          {comparingPeriods && periodView === 'failed' && (
            <div className="goal-delivery-error" role="alert">
              没能核实上期交付。
              <button type="button" onClick={() => void read('compare')}>重试对比</button>
            </div>
          )}
          {periodView === 'open' && period?.previous && (
            <HistoryComparison
              key={`${selected.id}:${period.previous.id}`}
              result={selected}
              comparison={{ ...period, previous: period.previous }}
              onOpen={onOpen}
              onOpenPeriod={onOpenPeriod}
              onRetry={() => void read('compare')}
            />
          )}
          {!comparingPeriods && comparisonError && <p role="alert">{comparisonError}</p>}
          {!comparingPeriods && comparisonId && !comparison && !comparisonError && <p role="status">正在读取对比版本…</p>}
          {comparison && <ResultChanges before={comparison.response} after={current.response} />}
          {currentTask && canCheckMeeting(currentTask, current.response) &&
            <MeetingEvidence taskId={selected.taskId} botId={selected.botId} online={!!currentTask.appSource} />}
          <div className="task-artifact-actions">
            <CopyResultButton text={current.response} />
            <SettingsButton type="button" disabled={busy} onClick={() => void save(selected.excluded !== false)}>
              {busy ? '正在保存…' : selected.excluded === false ? '取消保存' : '保存为成果'}
            </SettingsButton>
            {privateActions && (
              <SettingsButton
                type="button"
                disabled={busy || librarySaved.includes(selected.id)}
                onClick={() => void saveLibrary()}
              >
                {librarySaved.includes(selected.id) ? '已存入资料' : '存入资料'}
              </SettingsButton>
            )}
            {privateActions && onSchedule && currentTask && (
              <SettingsButton
                type="button" disabled={busy}
                title={SCHEDULE_NOTE} onClick={() => onSchedule(currentTask, selected)}
              >
                按此方式定时做
              </SettingsButton>
            )}
          </div>
          {privateActions && onSchedule && <p className="results-note">{SCHEDULE_NOTE}</p>}
          {privateActions && <ResultPractice result={selected} facts={current.facts ?? pageFacts(selected, currentTask)} />}
          {currentTask?.messageRecalledAt && <p className="results-note">原请求已撤回，无法据此创建计划。</p>}
          {currentTask?.parentTaskId && !group && <p className="results-note">交办成果仅供查看，不能用于个人计划。</p>}
          {group && <p className="results-note">群聊成果不存入个人资料；继续讨论请回原群聊。</p>}
          {actionError && <p role="alert">{actionError}</p>}
        </>
      )}
      {(error || taskError || comparisonError) && (
        <SettingsButton type="button" onClick={() => setAttempt(value => value + 1)}>重试加载</SettingsButton>
      )}
    </section>
  );
}

// Recheck the source at the moment of opening. Switching editions or closing the panel invalidates a pending read.
function HistoryComparison({ result, comparison, onOpen, onOpenPeriod, onRetry }: Pick<Props, 'result' | 'onOpen' | 'onOpenPeriod'> & {
  comparison: DeliveryComparison;
  onRetry: () => void;
}) {
  const [target, setTarget] = useState<Edition>();
  const [failed, setFailed] = useState<Edition>();
  const compareWith = comparison.previous.id;
  const fallback = onOpenPeriod ? undefined : onOpen;
  useEffect(() => {
    if (!target) return;
    let active = true;
    setFailed(undefined);
    void readDelivery(result.botId, target).then(detail => {
      if (!active) return;
      if (onOpenPeriod) onOpenPeriod(detail, { result, compareWith });
      else fallback?.(detail.deliverable);
    }).catch(() => {
      if (active) { setTarget(undefined); setFailed(target); }
    });
    return () => { active = false; };
  }, [target, result, compareWith, onOpenPeriod, fallback]);
  return (
    <>
      {target && <p role="status">正在打开交付…</p>}
      {failed && (
        <div className="goal-delivery-error" role="alert">
          无法打开这份成果，请检查它是否仍可查看。
          <button type="button" onClick={() => setTarget(failed)}>重试打开</button>
        </div>
      )}
      <PeriodChanges botId={result.botId} current={result} comparison={comparison} open={setTarget} onRetry={onRetry} />
    </>
  );
}
