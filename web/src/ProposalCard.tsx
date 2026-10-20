import { useState } from 'react';
import type { ActionProposal } from '../../src/contracts/domain.js';
import { Icon } from './icons.js';

const TOOL_LABELS: Record<ActionProposal['tool'], string> = {
  create_bot: '创建 Bot 提议',
  manage_routine: '例行任务提议',
  delegate_to_bot: '任务交接提议',
  remember: '记忆提议',
  connector_write: '发送到外部应用',
};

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
}

export function ProposalCard({
  proposal,
  onConfirm,
  onDismiss,
  onOpenBot,
  busy = false,
}: ProposalCardProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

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
  const statusLabel = STATUS_LABELS[proposal.status] ?? proposal.status;

  return (
    <article
      className={`proposal-card status-${proposal.status}`}
      aria-label={`${toolLabel} · ${statusLabel}`}
    >
      <header className="proposal-card-header">
        <span className="proposal-tool-badge">
          <Icon name="spark" />
          {toolLabel}
        </span>
        <span className={`proposal-status-badge status-${proposal.status}`}>
          {statusLabel}
        </span>
      </header>

      <div className="proposal-card-body">
        <strong className="proposal-summary">{proposal.summary}</strong>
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
            {submitting ? '正在执行…' : '确认执行'}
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
            <Icon name="check" />
            <span>{proposal.result.summary}</span>
          </div>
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

      {error && <p className="proposal-error">{error}</p>}
    </article>
  );
}
