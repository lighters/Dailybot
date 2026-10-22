import { useId, useRef, useState } from 'react';
import type { ActionProposal } from '../../src/contracts/domain.js';
import { Icon } from './icons.js';
import { api } from './api.js';
import { compareResultLines } from './result-diff.js';
import { composing } from '../../src/contracts/shortcuts';

const TOOL_LABELS: Record<ActionProposal['tool'], string> = {
  create_bot: '创建 Bot 提议',
  manage_routine: '例行任务提议',
  delegate_to_bot: '任务交接提议',
  remember: '记忆提议',
  connector_write: '发送到外部应用',
  library_write: '资料草稿',
  create_skill: '技能草稿',
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

interface ConnectorPreview {
  details: string[];
  body: string;
  /** The body's limits when the connector lets the user rewrite it on the card (R4-09); cards made before have none. */
  edit?: { minLength: number; maxLength: number };
}

/** What a connector write will send, as saved on the card when it was proposed: extra lines, then the body. */
function connectorPreview(proposal: ActionProposal): ConnectorPreview {
  const value = record(proposal.args.preview) ?? {};
  const details = Array.isArray(value.details) ? value.details.filter((line): line is string => typeof line === 'string') : [];
  const body = typeof value.body === 'string' ? value.body : '';
  const edit = record(proposal.args.edit);
  const limits = edit && typeof edit.maxLength === 'number'
    ? { minLength: typeof edit.minLength === 'number' ? edit.minLength : 0, maxLength: edit.maxLength }
    : undefined;
  return { details, body, edit: limits };
}

function previewText({ details, body }: ConnectorPreview): string {
  return [...details, ...(details.length ? [''] : []), body].join('\n');
}

/** Measured like the server and the schema measure it: trimmed, in characters. */
function editLength(textValue: string): number {
  return Array.from(textValue.trim()).length;
}

function editProblem(length: number, limits: { minLength: number; maxLength: number }): string {
  if (length > limits.maxLength) return '超过上限，发送前请删减';
  if (length < limits.minLength) return '正文不能为空';
  return '';
}

const DIFF_LABELS = { added: '新增', removed: '删除' } as const;

/** The user's edit against the model's draft, line by line, the same comparison the result versions use. */
function EditDiff({ draftText, finalText }: { draftText: string; finalText: string }) {
  return (
    <div className="proposal-diff" tabIndex={0} aria-label="与助手的草稿相比的修改">
      <p className="proposal-diff-note">与助手的草稿相比</p>
      {compareResultLines(draftText, finalText).map((line, index) => (
        <div className={`proposal-diff-line ${line.kind}`} key={index}>
          {line.kind !== 'same' && <span className="visually-hidden">{DIFF_LABELS[line.kind]}：</span>}
          {line.text || '\u00a0'}
        </div>
      ))}
    </div>
  );
}

function confirmLabel(tool: ActionProposal['tool'], sends: boolean): string {
  if (sends) return '确认发送';
  if (tool === 'library_write') return '保存到资料';
  if (tool === 'create_skill') return '保存为技能';
  return '确认执行';
}

/** The text the user reads before a draft is saved: a note's content, or a skill's when-to-use and steps. */
function draftText(proposal: ActionProposal): string | undefined {
  const { content, whenToUse, body } = proposal.args;
  if (proposal.tool === 'library_write' && typeof content === 'string') return content;
  if (proposal.tool === 'create_skill' && typeof whenToUse === 'string' && typeof body === 'string') {
    return `适用场景：${whenToUse}\n\n${body}`;
  }
  return undefined;
}

// A confirmed card sends each part as its own message at once (docs/plans/2026-10-22-confirmed-handoff-order.md);
// only a request that names them in order runs them one after another.
const SIDE_BY_SIDE_NOTE =
  '确认后会同时交给这些助手，它们彼此看不到对方的结果。如果有先后依赖，可以直接按先后点名，例如“让会议助手……，再让研究助手……”。';

const STATUS_LABELS: Record<ActionProposal['status'], string> = {
  pending: '待确认',
  confirmed: '已确认',
  dismissed: '已取消',
  expired: '已失效',
  failed: '失败',
};

interface ProposalCardProps {
  proposal: ActionProposal;
  /** Rejects when the confirm was refused, so an edit in progress stays on the card. */
  onConfirm: (proposalId: string, editedText?: string) => Promise<void>;
  onDismiss: (proposalId: string) => Promise<void>;
  onOpenBot?: (botId: string) => void;
  busy?: boolean;
  /** Made by a group's host: confirming @-mentions the members in the group instead of messaging them apart. */
  inGroup?: boolean;
}

const IN_GROUP_NOTE = '确认后会在群里 @ 这些助手，按顺序各自回复，后面的能看到前面的回复。';

export function ProposalCard({
  onConfirm,
  onDismiss,
  onOpenBot,
  busy = false,
  inGroup = false,
  proposal: shown,
}: ProposalCardProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  // A reconcile answers with the updated card; it is shown until the chat's own copy catches up.
  const [checked, setChecked] = useState<ActionProposal>();
  const proposal = checked && checked.updatedAt >= shown.updatedAt ? checked : shown;
  const write = proposal.tool === 'connector_write' ? connectorPreview(proposal) : undefined;
  // The text being edited; undefined while the card shows the draft.
  const [editing, setEditing] = useState<string>();
  const editRef = useRef<HTMLTextAreaElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const counterId = useId();
  // A card settled elsewhere (another device, a recall) while being edited closes the editor.
  const editorOpen = editing !== undefined && shown.status === 'pending';
  const length = editorOpen ? editLength(editing) : 0;
  const problem = write?.edit && editorOpen ? editProblem(length, write.edit) : '';
  // The user reads the whole draft before it becomes a note.
  const draft = draftText(proposal);
  const sideBySide = proposal.tool === 'delegate_to_bot'
    && Array.isArray(proposal.args.delegations) && proposal.args.delegations.length > 1;

  const handleReconcile = async () => {
    if (!proposal.actionId || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      setChecked(await api<ActionProposal>(`/api/external-actions/${proposal.actionId}/reconcile`, {}));
    } catch (e) {
      setError(e instanceof Error ? e.message : '核对失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirm = async () => {
    if (submitting || busy || problem) return;
    setSubmitting(true);
    setError('');
    try {
      await onConfirm(proposal.proposalId, editing);
      const edited = editing !== undefined;
      setEditing(undefined);
      // The editor and its buttons are gone; the card itself, now saying what was sent, takes the focus.
      if (edited) requestAnimationFrame(() => cardRef.current?.focus());
    } catch (e) {
      setError(e instanceof Error ? e.message : '确认失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDismiss = async () => {
    if (submitting || busy) return;
    setSubmitting(true);
    setError('');
    try {
      await onDismiss(proposal.proposalId);
    } catch (e) {
      setError(e instanceof Error ? e.message : '取消失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const startEditing = () => {
    setError('');
    setEditing(write?.body ?? '');
    requestAnimationFrame(() => editRef.current?.focus());
  };

  const stopEditing = () => {
    setError('');
    setEditing(undefined);
    // The button that opened the editor is back once the textarea is gone.
    requestAnimationFrame(() => editButtonRef.current?.focus());
  };

  const isPending = proposal.status === 'pending';
  const isConfirmed = proposal.status === 'confirmed';
  const isDismissed = proposal.status === 'dismissed';
  const toolLabel = TOOL_LABELS[proposal.tool] ?? '操作提议';
  // A confirmed write without a receipt has not been shown to have happened; it must not read as done.
  const unsettled = write !== undefined && isConfirmed && Boolean(proposal.actionId) && !proposal.result?.url;
  const sending = unsettled && proposal.result?.summary === '正在发送';
  const statusLabel = sending ? '正在发送' : unsettled ? '结果待核对' : STATUS_LABELS[proposal.status] ?? proposal.status;
  const statusClass = unsettled ? 'status-unsettled' : `status-${proposal.status}`;

  return (
    <article
      ref={cardRef}
      tabIndex={-1}
      className={`proposal-card ${statusClass}`}
      aria-label={`${toolLabel} · ${statusLabel}`}
    >
      <header className="proposal-card-header">
        <span className="proposal-tool-badge">
          <Icon name="spark" />
          {toolLabel}
        </span>
        <span className={`proposal-status-badge ${statusClass}`}>
          {statusLabel}
        </span>
      </header>

      <div className="proposal-card-body">
        <strong className="proposal-summary">{proposal.summary}</strong>
        {write && !editorOpen && !proposal.edit && <pre className="proposal-preview">{previewText(write)}</pre>}
        {write && !editorOpen && proposal.edit && (
          <>
            {write.details.length > 0 && <pre className="proposal-preview">{write.details.join('\n')}</pre>}
            <EditDiff draftText={proposal.edit.draftText} finalText={proposal.edit.finalText} />
          </>
        )}
        {write?.edit && editorOpen && (
          <div className="proposal-edit">
            {write.details.length > 0 && <pre className="proposal-preview">{write.details.join('\n')}</pre>}
            <textarea
              ref={editRef}
              className="proposal-edit-text"
              aria-label="修改要发送的正文"
              aria-describedby={counterId}
              aria-invalid={problem ? true : undefined}
              rows={6}
              value={editing}
              disabled={submitting}
              onChange={event => setEditing(event.target.value)}
              onKeyDown={event => {
                // Escape leaves the edit, not the page's panels; while an input method composes it is the method's.
                if (event.key !== 'Escape' || composing(event.nativeEvent) || submitting) return;
                event.stopPropagation();
                stopEditing();
              }}
            />
            <p id={counterId} className={problem ? 'proposal-edit-count invalid' : 'proposal-edit-count'}>
              {`已写 ${length} / 上限 ${write.edit.maxLength} 字`}{problem && ` · ${problem}`}
            </p>
          </div>
        )}
        {draft !== undefined && (
          // Scrollable, so it takes focus for keyboard scrolling.
          <pre className="proposal-preview" tabIndex={0} aria-label="草稿内容">{draft}</pre>
        )}
        {inGroup && isPending && <p className="proposal-instruction">{IN_GROUP_NOTE}</p>}
        {!inGroup && sideBySide && proposal.status === 'pending' && <p className="proposal-instruction">{SIDE_BY_SIDE_NOTE}</p>}
        {proposal.instruction && (
          <p className="proposal-instruction">
            来自指令：“{proposal.instruction}”
          </p>
        )}
      </div>

      {isPending && (
        <footer className="proposal-actions">
          <button
            type="button"
            className="proposal-btn-confirm"
            disabled={submitting || busy || Boolean(problem)}
            onClick={() => void handleConfirm()}
          >
            {submitting ? '正在执行…' : confirmLabel(proposal.tool, write !== undefined)}
          </button>
          {write?.edit && !editorOpen && (
            <button
              ref={editButtonRef}
              type="button"
              className="proposal-btn-dismiss"
              disabled={submitting || busy}
              onClick={startEditing}
            >
              编辑
            </button>
          )}
          {!editorOpen ? (
            <button
              type="button"
              className="proposal-btn-dismiss"
              disabled={submitting || busy}
              onClick={() => void handleDismiss()}
            >
              取消
            </button>
          ) : (
            <button type="button" className="proposal-btn-dismiss" disabled={submitting} onClick={stopEditing}>
              取消修改
            </button>
          )}
        </footer>
      )}

      {isConfirmed && proposal.result && (
        <footer className="proposal-result">
          <div className="proposal-result-heading">
            {!unsettled && <Icon name="check" />}
            <span>{proposal.result.summary}</span>
          </div>
          {proposal.result.url && (
            <a className="proposal-open-bot" href={proposal.result.url} target="_blank" rel="noreferrer">
              查看 <Icon name="arrow" />
            </a>
          )}
          {unsettled && !sending && (
            <button type="button" className="proposal-open-bot" disabled={submitting} onClick={() => void handleReconcile()}>
              核对结果
            </button>
          )}
          {proposal.result.botId && onOpenBot && (
            <button
              type="button"
              className="proposal-open-bot"
              onClick={() => onOpenBot(proposal.result!.botId!)}
            >
              打开 Bot <Icon name="arrow" />
            </button>
          )}
        </footer>
      )}

      {isDismissed && (
        <footer className="proposal-dismissed-note">已取消该操作</footer>
      )}

      {proposal.status === 'failed' && proposal.error && <p className="proposal-error">{proposal.error}</p>}
      {error && <p className="proposal-error" role="alert">{error}</p>}
    </article>
  );
}
