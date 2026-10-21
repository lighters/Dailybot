import { useEffect, useRef, useState } from 'react';
import { REACTION_EMOJIS } from '../../src/contracts/message-actions';
import { Icon } from './icons';
import { useDismiss } from './popover';
import { copyText, type CopyState } from './TaskArtifacts';
import { useInertOutside } from './modal';

const COPY_FEEDBACK_MS = 1500;
const COPY_FEEDBACK: Record<CopyState, string> = { idle: '', copied: '已复制', failed: '复制失败，请长按选中' };
const RECALL_POINTS = [
  '之后的回复不再参考这条消息和它的回复；撤回前已生成的对话摘要不会重写。',
  '还在进行的任务会停止。',
  '已经执行的操作不会撤销，例如保存的例行任务、确认的记忆、运行过的命令，以及交给其他助手的工作和交给它的说明。',
  '已经发给模型的内容无法收回。',
];
/** How much of a quoted message the composer strip and the bubble show; the task keeps the whole text. */
const QUOTE_EXCERPT_CHARACTERS = 120;

/** One line of a quoted message for the composer strip and the bubble. */
export function quoteExcerpt(content: string): string {
  const flat = content.replace(/\s+/gu, ' ').trim();
  return flat.length > QUOTE_EXCERPT_CHARACTERS ? `${flat.slice(0, QUOTE_EXCERPT_CHARACTERS)}…` : flat;
}

type Popover = 'reactions' | 'more';

type MessageActionsProps = {
  content: string;
  /** The emoji already on this message: the picker marks it, and choosing it again removes it. */
  reaction?: string;
  /** Absent when this chat cannot react (archived). */
  onReact?: (emoji: string | null) => void;
  /** Absent when this chat cannot reply (archived). */
  onReply?: () => void;
  /** Absent unless this is the user's own chat message and the chat can recall. */
  onRecall?: () => void;
};

/**
 * The Grok Bot toolbar of a message (R1-11): 表情回应, 回复 and 更多 (copy, recall). The menus stay in the DOM and are
 * hidden while closed, so static rendering shows what each message offers.
 */
export function MessageActions({ content, reaction, onReact, onReply, onRecall }: MessageActionsProps) {
  const root = useRef<HTMLDivElement>(null);
  const reactButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<Popover>();
  const [feedback, setFeedback] = useState<CopyState>('idle');
  useDismiss(root, open !== undefined, () => setOpen(undefined));
  // Opening a menu moves focus into it, so the toolbar (shown on focus-within) stays while the menu is used.
  useEffect(() => {
    if (!open) return;
    const first = root.current?.querySelector<HTMLButtonElement>('.action-menu:not([hidden]) button');
    first?.focus();
  }, [open]);
  function close(opener: Popover) {
    setOpen(undefined);
    (opener === 'reactions' ? reactButton : moreButton).current?.focus();
  }
  function onMenuKey(event: React.KeyboardEvent, opener: Popover) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close(opener);
  }
  async function copy() {
    close('more');
    setFeedback(await copyText(navigator.clipboard, content));
    window.setTimeout(() => setFeedback('idle'), COPY_FEEDBACK_MS);
  }
  // Tabbing out of an open menu closes it, so the toolbar does not stay expanded once focus has left it.
  function onBlur(event: React.FocusEvent) {
    const next = event.relatedTarget;
    if (open && !(next instanceof Node && root.current?.contains(next))) setOpen(undefined);
  }
  return (
    <div className="message-actions" role="toolbar" aria-label="消息操作" ref={root} onBlur={onBlur}>
      {onReact && (
        <div className="action-popover">
          <button
            type="button"
            className="message-action"
            aria-label="表情回应"
            aria-haspopup="menu"
            aria-expanded={open === 'reactions'}
            ref={reactButton}
            onClick={() => setOpen(open === 'reactions' ? undefined : 'reactions')}
          >
            <Icon name="smile"/>
          </button>
          <div
            className="action-menu reaction-menu"
            role="menu"
            aria-label="选择表情"
            hidden={open !== 'reactions'}
            onKeyDown={event => onMenuKey(event, 'reactions')}
          >
            {REACTION_EMOJIS.map(emoji => (
              <button
                key={emoji}
                type="button"
                role="menuitemradio"
                aria-checked={reaction === emoji}
                onClick={() => { close('reactions'); onReact(reaction === emoji ? null : emoji); }}
              >{emoji}</button>
            ))}
          </div>
        </div>
      )}
      {onReply && (
        <button type="button" className="message-action" aria-label="回复这条消息" onClick={onReply}>
          <Icon name="undo"/>
        </button>
      )}
      <div className="action-popover">
        <button
          type="button"
          className="message-action"
          aria-label="更多操作"
          aria-haspopup="menu"
          aria-expanded={open === 'more'}
          ref={moreButton}
          onClick={() => setOpen(open === 'more' ? undefined : 'more')}
        >
          <Icon name="more"/>
        </button>
        <div
          className="action-menu more-menu"
          role="menu"
          aria-label="更多"
          hidden={open !== 'more'}
          onKeyDown={event => onMenuKey(event, 'more')}
        >
          <button type="button" role="menuitem" aria-label="复制这条消息" onClick={() => void copy()}>
            <Icon name="copy"/>复制
          </button>
          {onRecall && (
            <button type="button" role="menuitem" aria-label="撤回这条消息" onClick={() => { close('more'); onRecall(); }}>
              <Icon name="ban"/>撤回
            </button>
          )}
        </div>
      </div>
      <span className="copy-feedback" role="status" aria-live="polite">{COPY_FEEDBACK[feedback]}</span>
    </div>
  );
}

type ComposerQuoteProps = { author: string; content: string; onCancel: () => void };

/** The message waiting to be replied to, above the composer (回复); × drops it without sending. */
export function ComposerQuote({ author, content, onCancel }: ComposerQuoteProps) {
  return (
    <div className="composer-quote" role="status">
      <Icon name="undo"/>
      <span className="composer-quote-text">
        <strong>回复 {author}</strong>
        <span>{quoteExcerpt(content)}</span>
      </span>
      <button type="button" aria-label="取消引用" onClick={onCancel}><Icon name="close"/></button>
    </div>
  );
}

type RecallDialogProps = { busy: boolean; onConfirm: () => void; onCancel: () => void };

export function RecallDialog({ busy, onConfirm, onCancel }: RecallDialogProps) {
  const modal = useRef<HTMLElement>(null);
  useInertOutside(modal);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [onCancel]);
  return (
    <div className="modal-backdrop">
      <section ref={modal} className="recall-dialog" role="alertdialog" aria-modal="true" aria-labelledby="recall-title">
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
