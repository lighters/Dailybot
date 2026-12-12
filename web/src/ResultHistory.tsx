import { pageFacts, pageNotices, pageVersionLabel, type PageFacts } from '../../src/contracts/page-facts';
import { useEffect, useMemo, useState } from 'react';
import type { Deliverable } from '../../src/contracts/deliverable';
import type { TaskRecord } from '../../src/contracts/domain';
import { api } from './api';
import { compareResultLines } from './result-diff';
import { versionLabels } from './ResultsPanel';
import { shanghaiTime } from './shanghai-time';
import { SettingsButton } from './SettingsButton';
import { CopyResultButton } from './TaskArtifacts';

export type ResultHistoryDetail = {
  deliverable: Deliverable;
  versions: Deliverable[];
  facts?: PageFacts;
  response: string;
  task?: TaskRecord;
  comparison?: { id: string; response: string };
};
type Props = {
  result: Deliverable;
  onBack: () => void;
  onOpen: (result: Deliverable) => void;
  onChanged: () => void;
  onSchedule?: (task: TaskRecord, result: Deliverable) => void;
  /** Hydrated detail is displayed immediately; mounting still refreshes it from the host. */
  initialDetail?: ResultHistoryDetail;
};
const MAX_VISIBLE_CHANGES = 200;
const SCHEDULE_NOTE = '只打开计划草稿，保存后才执行；保存成果不会自动创建计划或目标。';

export function ResultHistory(props: Props) {
  return <HistoryPage key={props.result.id} {...props} />;
}

function HistoryPage({ result, onBack, onOpen, onChanged, onSchedule, initialDetail }: Props) {
  const seed = initialDetail?.deliverable.id === result.id ? initialDetail : undefined;
  const [selectedId, setSelectedId] = useState(result.id);
  const [detail, setDetail] = useState(seed);
  const [task, setTask] = useState(seed?.task);
  const [comparisonId, setComparisonId] = useState(seed?.deliverable.previousId ?? '');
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
  const currentTask = task && task.taskId === selected?.taskId && task.botId === selected.botId ? task : undefined;

  useEffect(() => {
    let active = true;
    setError('');
    setActionError('');
    void api<ResultHistoryDetail>(`/api/deliverables/${encodeURIComponent(selectedId)}`).then(value => {
      if (!active) return;
      setDetail(value);
      setComparisonId(value.deliverable.previousId ?? '');
    }).catch(() => {
      if (!active) return;
      setDetail(undefined);
      setError('没能读取成果，请重试。');
    });
    return () => { active = false; };
  }, [selectedId, attempt]);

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
    if (comparisonId) {
      void api<ResultHistoryDetail>(`/api/deliverables/${encodeURIComponent(comparisonId)}`).then(value => {
        if (active) setBefore({ id: comparisonId, response: value.response });
      }).catch(() => {
        if (!active) return;
        setBefore(undefined);
        setComparisonError('没能读取对比版本，请重试。');
      });
    }
    return () => { active = false; };
  }, [comparisonId, attempt]);

  const changes = useMemo(() => current && comparisonId && before?.id === comparisonId
    ? compareResultLines(before.response, current.response).filter(line => line.kind !== 'same')
    : undefined, [current, before, comparisonId]);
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
      const receipt = await api<{ deliverable: Deliverable }>(
        `/api/tasks/${encodeURIComponent(current.deliverable.taskId)}/deliverable`, { saved },
      );
      setDetail({ ...current, deliverable: receipt.deliverable });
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
                  setSelectedId(event.target.value);
                  setComparisonId('');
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
            <label>对比版本
              <select value={comparisonId} onChange={event => setComparisonId(event.target.value)}>
                <option value="">不对比</option>
                {current.versions.filter(version => version.id !== selectedId).map(version => (
                  <option key={version.id} value={version.id}>{labels.get(version.id)}</option>
                ))}
              </select>
            </label>
          </div>
          {comparisonError && <p role="alert">{comparisonError}</p>}
          {comparisonId && !changes && !comparisonError && <p role="status">正在读取对比版本…</p>}
          {changes && (
            <section className="result-diff" aria-label="版本文字变化">
              <h4>文字变化</h4>
              <p>从所选对比版本到当前版逐行比较；这是文字差异，不代表结论已核验。</p>
              {changes.length === 0 && <p>没有文字变化。</p>}
              {changes.slice(0, MAX_VISIBLE_CHANGES).map((line, index) => (
                <div className={`result-diff-line ${line.kind}`} key={index}>
                  <span>{line.kind === 'added' ? '新增' : '移除'}</span><pre>{line.text || '（空行）'}</pre>
                </div>
              ))}
              {changes.length > MAX_VISIBLE_CHANGES && <p>仅展示前 {MAX_VISIBLE_CHANGES} 行变化，请打开对应版本核对全文。</p>}
            </section>
          )}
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
