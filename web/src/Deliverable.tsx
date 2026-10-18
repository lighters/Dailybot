import type { TaskRecord } from '../../src/contracts/domain';
import { deliverableTitle, isDeliverable, type Deliverable } from '../../src/contracts/deliverable';
import { CopyResultButton } from './TaskArtifacts';

export { deliverableTitle, isDeliverable };

type DeliverableCardProps = {
  task: TaskRecord;
  deliverable?: Deliverable;
  onSchedule?: (task: TaskRecord) => void;
  onRevise?: (deliverable: Deliverable) => void;
};

export function DeliverableCard({ task, deliverable, onSchedule, onRevise }: DeliverableCardProps) {
  const response = task.response;
  // A saved-plan confirmation already has its plan receipt; it is not a result to hand over.
  if (task.routineResult) return null;
  if (task.status !== 'succeeded' || !response?.trim() || !isDeliverable(response)) return null;
  return (
    <div className="deliverable-card">
      <div className="deliverable-heading">
        <span className="deliverable-kind">成果</span>
        <strong>{deliverableTitle(response)}</strong>
        {deliverable && deliverable.version > 1 && <span className="deliverable-version">第 {deliverable.version} 版</span>}
        <span className="deliverable-size">{response.length} 字</span>
      </div>
      <div className="task-artifact-actions">
        <CopyResultButton text={response} />
        <a className="task-artifact-link" href={`/api/tasks/${encodeURIComponent(task.taskId)}/artifact`} download>
          下载 Markdown <span aria-hidden="true">↓</span>
        </a>
        {deliverable && onRevise && (
          <button type="button" className="task-artifact-copy" onClick={() => onRevise(deliverable)}>继续修改</button>
        )}
        {onSchedule && (
          <button type="button" className="task-artifact-copy" onClick={() => onSchedule(task)}>按此方式定时做</button>
        )}
      </div>
    </div>
  );
}
