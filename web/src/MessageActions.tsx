import { useEffect, useState } from 'react';
import { Icon } from './icons';
import { copyText, type CopyState } from './TaskArtifacts';

const COPY_FEEDBACK_MS = 1500;
const COPY_LABELS: Record<CopyState, string> = { idle: '复制', copied: '已复制', failed: '复制失败，请长按选中' };
const RECALL_POINTS = [
  '之后的回复不再参考这条消息和它的回复；撤回前已生成的对话摘要不会重写。',
  '还在进行的任务会停止。',
  '已经执行的操作不会撤销，例如保存的例行任务、确认的记忆、运行过的命令，以及交给其他助手的工作和交给它的说明。',
  '已经发给模型的内容无法收回。',
];

type MessageActionsProps = { content: string; onRecall?: () => void };

/** Copy for any message with text; recall only when the caller allows it for this message. */
export function MessageActions({ content, onRecall }: MessageActionsProps) {
  const [state, setState] = useState<CopyState>('idle');
  async function copy() {
    setState(await copyText(navigator.clipboard, content));
    window.setTimeout(() => setState('idle'), COPY_FEEDBACK_MS);
  }
  return (
    <div className="message-actions">
      <button type="button" aria-label="复制这条消息" onClick={() => void copy()} aria-live="polite">
        <Icon name="copy"/>{COPY_LABELS[state]}
      </button>
      {onRecall && (
        <button type="button" aria-label="撤回这条消息" onClick={onRecall}>
          <Icon name="undo"/>撤回
        </button>
      )}
    </div>
  );
}

type RecallDialogProps = { busy: boolean; onConfirm: () => void; onCancel: () => void };

export function RecallDialog({ busy, onConfirm, onCancel }: RecallDialogProps) {
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [onCancel]);
  return (
    <div className="modal-backdrop">
      <section className="recall-dialog" role="alertdialog" aria-modal="true" aria-labelledby="recall-title">
        <h2 id="recall-title">撤回这条消息？</h2>
        <ul>
          {RECALL_POINTS.map(point => <li key={point}>{point}</li>)}
        </ul>
        <div className="recall-actions">
          <button type="button" onClick={onCancel} disabled={busy}>取消</button>
          <button type="button" className="recall-confirm" onClick={onConfirm} disabled={busy} autoFocus>
            {busy ? '正在撤回…' : '撤回'}
          </button>
        </div>
      </section>
    </div>
  );
}
