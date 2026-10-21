import { useState } from 'react';
import { isLiveTask, type TaskRecord } from '../../src/contracts/domain';
import { deliverableFileName, deliverableTitle, isDeliverable, type Deliverable } from '../../src/contracts/deliverable';
import { CopyResultButton } from './TaskArtifacts';

// The page cannot see whether or where the browser saved the file, so the note only names it.
const DOWNLOAD_STARTED = (fileName: string) => `下载文件名：「${fileName}」，保存位置以浏览器或系统设置为准`;

/** A reply that could be a result at all: a finished, unrecalled answer of the user's own chat. */
function resultCandidate(task: TaskRecord): boolean {
  if (task.routineResult || task.origin === 'summary' || task.origin === 'delegation') return false;
  return task.status === 'succeeded' && Boolean(task.response?.trim()) && !task.messageRecalledAt;
}

/**
 * Whether this reply is a result with its own card: the chat then shows the reply as a document (direction B).
 * An explicit save or removal wins over the format heuristic.
 */
export function showsResultCard(task: TaskRecord, deliverable?: Deliverable): boolean {
  if (!resultCandidate(task)) return false;
  return deliverable ? !deliverable.excluded : isDeliverable(task.response ?? '');
}

type DeliverableCardProps = {
  task: TaskRecord;
  deliverable?: Deliverable;
  onSchedule?: (task: TaskRecord) => void;
  onRevise?: (deliverable: Deliverable) => void;
  onReview?: (deliverable: Deliverable) => void;
  onSave?: (task: TaskRecord, saved: boolean) => Promise<void>;
  /** This result is already a Library note (R2-09). */
  savedToLibrary?: boolean;
  onSaveToLibrary?: (task: TaskRecord) => void;
};

export function DeliverableCard(props: DeliverableCardProps) {
  const { task, deliverable, onSchedule, onRevise, onReview, onSave, savedToLibrary, onSaveToLibrary } = props;
  const [downloaded, setDownloaded] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const response = task.response;
  // A saved-plan confirmation already has its plan receipt; it is not a result to hand over.
  if (!resultCandidate(task) || !response) return null;
  const title = deliverable?.title ?? deliverableTitle(response);
  async function setSaved(value: boolean) {
    if (!onSave) return;
    setBusy(true); setError('');
    try { await onSave(task, value); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  if (!showsResultCard(task, deliverable)) return onSave ? (
    <div className="result-save-action">
      <button type="button" disabled={busy} onClick={() => void setSaved(true)}>
        {busy ? '正在保存…' : '保存为成果'}
      </button>
      {deliverable?.excluded && <span>已从成果区移除，聊天仍保留</span>}
      {error && <p role="alert">{error}</p>}
    </div>
  ) : null;
  const fileName = deliverableFileName(title, deliverable?.version ?? 1, new Date(task.updatedAt));
  const taskPath = `/api/tasks/${encodeURIComponent(task.taskId)}`;
  async function downloadHtml() {
    try {
      const { resultDocument } = await import('./ResultDocument');
      const content = resultDocument({
        title, version: deliverable?.version ?? 1, savedAt: task.updatedAt,
        content: response ?? '', simulated: !isLiveTask(task),
      });
      const url = URL.createObjectURL(new Blob([content], { type: 'text/html;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName.replace(/\.md$/u, '.html');
      document.body.append(link);
      link.click();
      link.remove();
      const DOWNLOAD_URL_LIFETIME_MS = 60_000;
      window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
      setDownloaded(link.download);
    } catch {
      setError('文档下载未能开始，请重试或下载 Markdown。');
    }
  }
  return (
    <div className="deliverable-card">
      <div className="deliverable-heading">
        <span className="deliverable-kind">{deliverable?.excluded === false ? '成果' : '成果候选'}</span>
        {/* The reply above opens with the same title, so the strip under it does not repeat it on screen. */}
        <strong className="visually-hidden">{title}</strong>
        {deliverable && deliverable.version > 1 && <span className="deliverable-version">第 {deliverable.version} 版</span>}
        <span className="deliverable-size">{response.length} 字</span>
      </div>
      <div className="task-artifact-actions">
        <CopyResultButton text={response} />
        <a className="task-artifact-link" href={`${taskPath}/artifact`} download={fileName} onClick={() => setDownloaded(fileName)}>
          下载 Markdown <span aria-hidden="true">↓</span>
        </a>
        <button type="button" className="task-artifact-copy" onClick={() => void downloadHtml()}>下载文档 HTML</button>
        {deliverable && onReview && (
          <button type="button" className="task-artifact-copy" onClick={() => onReview(deliverable)}>预览与版本</button>
        )}
        {deliverable && onRevise && (
          <button type="button" className="task-artifact-copy" onClick={() => onRevise(deliverable)}>继续修改</button>
        )}
        {savedToLibrary ? (
          <span className="deliverable-saved">已存入资料</span>
        ) : deliverable && onSaveToLibrary && (
          <button type="button" className="task-artifact-copy" onClick={() => onSaveToLibrary(task)}>存入资料</button>
        )}
        {onSchedule && (
          <button type="button" className="task-artifact-copy" onClick={() => onSchedule(task)}>按此方式定时做</button>
        )}
        {onSave && deliverable?.excluded !== false && (
          <button type="button" className="task-artifact-record" disabled={busy} onClick={() => void setSaved(true)}>
            {busy ? '正在保存…' : '保存为成果'}
          </button>
        )}
        {onSave && (
          <button type="button" className="task-artifact-record" disabled={busy} onClick={() => void setSaved(false)}>
            {busy ? '正在移除…' : '取消成果'}
          </button>
        )}
        <a className="task-artifact-record" href={`${taskPath}/record`} download>导出工作记录</a>
      </div>
      {error && <p role="alert">{error}</p>}
      {downloaded && <p className="deliverable-download-note" role="status">{DOWNLOAD_STARTED(downloaded)}</p>}
    </div>
  );
}
