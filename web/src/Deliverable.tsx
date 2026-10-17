import type { TaskRecord } from '../../src/contracts/domain';
import { CopyResultButton } from './TaskArtifacts';

/** Replies at least this long read as a piece of work rather than a chat turn. */
const DELIVERABLE_MIN_CHARACTERS = 400;
const MIN_LIST_ITEMS = 3;
const TITLE_MAX_CHARACTERS = 40;

const HEADING = /^#{1,3}\s+(.+)$/mu;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}/mu;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.、)])\s+\S/gmu;

// A heuristic, not a model judgement: structure or length marks something worth keeping.
export function isDeliverable(text: string): boolean {
  if (text.length >= DELIVERABLE_MIN_CHARACTERS) return true;
  if (HEADING.test(text) || TABLE_RULE.test(text)) return true;
  return (text.match(LIST_ITEM)?.length ?? 0) >= MIN_LIST_ITEMS;
}

export function deliverableTitle(text: string): string {
  const heading = HEADING.exec(text)?.[1]?.trim();
  const line = heading ?? text.split('\n').find(row => row.trim())?.trim() ?? '成果';
  return line.length > TITLE_MAX_CHARACTERS ? `${line.slice(0, TITLE_MAX_CHARACTERS)}…` : line;
}

export function DeliverableCard({ task, onSchedule }: { task: TaskRecord; onSchedule?: (task: TaskRecord) => void }) {
  const response = task.response;
  // A saved-plan confirmation already has its plan receipt; it is not a result to hand over.
  if (task.routineResult) return null;
  if (task.status !== 'succeeded' || !response?.trim() || !isDeliverable(response)) return null;
  return (
    <div className="deliverable-card">
      <div className="deliverable-heading">
        <span className="deliverable-kind">成果</span>
        <strong>{deliverableTitle(response)}</strong>
        <span className="deliverable-size">{response.length} 字</span>
      </div>
      <div className="task-artifact-actions">
        <CopyResultButton text={response} />
        <a className="task-artifact-link" href={`/api/tasks/${encodeURIComponent(task.taskId)}/artifact`} download>
          下载 Markdown <span aria-hidden="true">↓</span>
        </a>
        {onSchedule && (
          <button type="button" className="task-artifact-copy" onClick={() => onSchedule(task)}>按此方式定时做</button>
        )}
      </div>
    </div>
  );
}
