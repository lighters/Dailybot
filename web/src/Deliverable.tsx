import { withDigest } from '../../src/contracts/digest';
import { useCallback, useRef, useState } from 'react';
import { isLiveTask, type ActionProposal, type TaskRecord } from '../../src/contracts/domain';
import { deliverableFileName, deliverableTitle, isDeliverable, type Deliverable } from '../../src/contracts/deliverable';
import { useDismiss } from './popover';
import { CopyResultButton } from './TaskArtifacts';

// The page cannot see whether or where the browser saved the file, so the note only names it.
const DOWNLOAD_STARTED = (fileName: string) => `下载文件名：「${fileName}」，保存位置以浏览器或系统设置为准`;
// The model stopped at the request's output cap (#71): the text ends early, and a result made from it is incomplete.
const TRUNCATED_NOTICE = '回复在输出上限处被截断';
const ONCE_RESULT_NOTE = '这次做一次的成果；保存成果不会自动创建计划或目标。';
const SCHEDULE_DRAFT_NOTE = '只打开草稿，保存计划后才会执行；可选择固定资料快照或每次读取最新资料。';

function TruncationNotice({ task }: { task: TaskRecord }) {
  return task.responseTruncated ? <span className="deliverable-truncated">{TRUNCATED_NOTICE}</span> : null;
}

// Cards whose reply only says "请看卡片": the text to keep is on the card, which saves it itself.
const DRAFT_CARDS: ReadonlySet<ActionProposal['tool']> = new Set(['create_skill', 'update_profile', 'create_goal']);

/** Whether a turn made a draft card, so its short reply is not offered as a result. */
export function pointsAtDraft(proposals: readonly ActionProposal[] | undefined, taskId: string): boolean {
  return Boolean(proposals?.some(card => card.taskId === taskId && DRAFT_CARDS.has(card.tool)));
}

/** A reply that could be a result at all: a finished, unrecalled answer of the user's own chat. */
function resultCandidate(task: TaskRecord): boolean {
  // A turn that asked a question card did no work yet; its reply only points at the card.
  if (task.routineResult || task.origin === 'summary' || task.origin === 'delegation' || task.questionId) return false;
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
  /** The turn made a skill draft or a role change: the work is on that card, not in the reply. */
  pointsAtDraft?: boolean;
  /** This result is already a Library note (R2-09). */
  savedToLibrary?: boolean;
  onSaveToLibrary?: (task: TaskRecord) => void;
};

export function DeliverableCard(props: DeliverableCardProps) {
  const { task, deliverable, onSchedule, onRevise, onReview, onSave, pointsAtDraft, savedToLibrary, onSaveToLibrary } = props;
  const [downloaded, setDownloaded] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRoot = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  useDismiss(menuRoot, menuOpen, closeMenu);
  const response = withDigest(task.response ?? '', task.digest);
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
  if (!showsResultCard(task, deliverable)) {
    // A short reply to a draft card only points at the card; one already saved keeps its state.
    if (!onSave || (pointsAtDraft && !deliverable)) return null;
    return (
      <div className="result-save-action">
        <TruncationNotice task={task} />
        <button type="button" disabled={busy} onClick={() => void setSaved(true)}>
          {busy ? '正在保存…' : '保存为成果'}
        </button>
        {deliverable?.excluded && <span>已从成果区移除，聊天仍保留</span>}
        {error && <p role="alert">{error}</p>}
      </div>
    );
  }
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
  const kind = deliverable?.excluded === false ? '成果' : '成果候选';
  const version = deliverable && deliverable.version > 1 ? ` · 第 ${deliverable.version} 版` : '';
  function choose(action: () => void) {
    setMenuOpen(false);
    action();
  }
  return (
    <div className="deliverable-card">
      <div className="deliverable-foot">
        {/* The reply above opens with the same title, so the strip under it does not repeat it on screen. */}
        <strong className="visually-hidden">{title}</strong>
        <span className="deliverable-status">{kind}{version} · {response.length} 字</span>
        <TruncationNotice task={task} />
        {onSave && deliverable?.excluded !== false && (
          <button type="button" className="deliverable-save" disabled={busy} onClick={() => void setSaved(true)}>
            {busy ? '正在保存…' : '保存为成果'}
          </button>
        )}
        <div className="task-artifact-actions">
          <CopyResultButton text={response} idleLabel="复制" />
          {deliverable && onRevise && (
            <button type="button" className="task-artifact-copy primary" onClick={() => onRevise(deliverable)}>继续修改</button>
          )}
          <div className="action-popover deliverable-more" ref={menuRoot}>
            <button
              type="button"
              className="task-artifact-copy"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(!menuOpen)}
            >
              更多 <span aria-hidden="true">⋯</span>
            </button>
            <div className="action-menu more-menu" role="menu" aria-label="成果的更多操作" hidden={!menuOpen}>
              <a
                role="menuitem"
                href={`${taskPath}/artifact`}
                download={fileName}
                onClick={() => choose(() => setDownloaded(fileName))}
              >
                下载 Markdown
              </a>
              <button type="button" role="menuitem" onClick={() => choose(() => void downloadHtml())}>
                下载文档（HTML，可打印成 PDF）
              </button>
              {savedToLibrary ? (
                <button type="button" role="menuitem" disabled>已存入资料</button>
              ) : deliverable && onSaveToLibrary && (
                <button type="button" role="menuitem" onClick={() => choose(() => onSaveToLibrary(task))}>存入资料</button>
              )}
              {onSchedule && (
                <button
                  type="button"
                  role="menuitem"
                  title={SCHEDULE_DRAFT_NOTE}
                  onClick={() => choose(() => onSchedule(task))}
                >
                  按此方式定时做
                </button>
              )}
              <hr />
              {deliverable && onReview && (
                <button type="button" role="menuitem" onClick={() => choose(() => onReview(deliverable))}>预览与版本</button>
              )}
              <a role="menuitem" href={`${taskPath}/record`} download onClick={() => setMenuOpen(false)}>导出工作记录</a>
              {onSave && (
                <>
                  <hr />
                  <button
                    type="button"
                    role="menuitem"
                    className="danger"
                    disabled={busy}
                    onClick={() => choose(() => void setSaved(false))}
                  >
                    不算成果
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
      {deliverable?.excluded === false && !task.routineExecution && (
        <p className="deliverable-download-note">{ONCE_RESULT_NOTE}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {downloaded && <p className="deliverable-download-note" role="status">{DOWNLOAD_STARTED(downloaded)}</p>}
    </div>
  );
}
