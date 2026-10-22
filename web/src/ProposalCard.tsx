import { useState } from 'react';
import type { ActionProposal } from '../../src/contracts/domain.js';
import { Icon } from './icons.js';
import { api } from './api.js';

const TOOL_LABELS: Record<ActionProposal['tool'], string> = {
  create_bot: '创建 Bot 提议',
  manage_routine: '例行任务提议',
  delegate_to_bot: '任务交接提议',
  remember: '记忆提议',
  connector_write: '发送到外部应用',
  library_write: '资料草稿',
  create_skill: '技能草稿',
};

/** What a connector write will send, as saved on the card when it was proposed: extra lines, then the body. */
function connectorPreview(proposal: ActionProposal): string {
  const preview = proposal.args.preview;
  if (!preview || typeof preview !== 'object' || Array.isArray(preview)) return '';
  const value = preview as Record<string, unknown>;
  const details = Array.isArray(value.details) ? value.details.filter((line): line is string => typeof line === 'string') : [];
  const body = typeof value.body === 'string' ? value.body : '';
  return [...details, ...(details.length ? [''] : []), body].join('\n');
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

export interface ProposalCardProps {
  proposal: ActionProposal;
  onConfirm: (proposalId: string) => Promise<void>;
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
    if (submitting || busy) return;
    setSubmitting(true);
    setError('');
    try {
      await onConfirm(proposal.proposalId);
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
        {write && <pre className="proposal-preview">{write}</pre>}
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
            disabled={submitting || busy}
            onClick={() => void handleConfirm()}
          >
            {submitting ? '正在执行…' : confirmLabel(proposal.tool, write !== undefined)}
          </button>
          <button
            type="button"
            className="proposal-btn-dismiss"
            disabled={submitting || busy}
            onClick={() => void handleDismiss()}
          >
            取消
          </button>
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
      {error && <p className="proposal-error">{error}</p>}
    </article>
  );
}
