import { useState } from 'react';
import type { TaskRecord } from '../../src/contracts/domain';
import { deliverableFileName, deliverableTitle, isDeliverable, type Deliverable } from '../../src/contracts/deliverable';
import { CopyResultButton } from './TaskArtifacts';

// The page cannot see whether or where the browser saved the file, so the note only names it.
const DOWNLOAD_STARTED = (fileName: string) => `下载文件名：「${fileName}」，保存位置以浏览器或系统设置为准`;

/** Whether this reply is a result with its own card: the chat then shows the reply as a document (direction B). */
export function showsResultCard(task: TaskRecord): boolean {
  return !task.routineResult && task.status === 'succeeded' && Boolean(task.response?.trim()) && isDeliverable(task.response ?? '');
}

type DeliverableCardProps = {
  task: TaskRecord;
  deliverable?: Deliverable;
  onSchedule?: (task: TaskRecord) => void;
  onRevise?: (deliverable: Deliverable) => void;
  /** This result is already a Library note (R2-09). */
  savedToLibrary?: boolean;
  onSaveToLibrary?: (task: TaskRecord) => void;
};

export function DeliverableCard({ task, deliverable, onSchedule, onRevise, savedToLibrary, onSaveToLibrary }: DeliverableCardProps) {
  const [downloaded, setDownloaded] = useState<string>();
  const response = task.response;
  // A saved-plan confirmation already has its plan receipt; it is not a result to hand over.
  if (!showsResultCard(task) || !response) return null;
  const title = deliverableTitle(response);
  const fileName = deliverableFileName(title, deliverable?.version ?? 1, new Date(task.updatedAt));
  const taskPath = `/api/tasks/${encodeURIComponent(task.taskId)}`;
  return (
    <div className="deliverable-card">
      <div className="deliverable-heading">
        <span className="deliverable-kind">成果</span>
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
        <a className="task-artifact-record" href={`${taskPath}/record`} download>导出工作记录</a>
      </div>
      {downloaded && <p className="deliverable-download-note" role="status">{DOWNLOAD_STARTED(downloaded)}</p>}
    </div>
  );
}
