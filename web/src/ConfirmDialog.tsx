import { useId } from 'react';
import { useModal } from './modal';

type ConfirmDialogProps = {
  title: string;
  /** What happens and what stays, one line each. */
  points: readonly string[];
  confirmLabel: string;
  busyLabel: string;
  busy: boolean;
  primaryAction?: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Asks before a destructive action, in the page: desktop web views may not show window.confirm. It starts on 取消,
 * so an Enter pressed out of habit does not carry the action out.
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const { title, points, confirmLabel, busyLabel, busy, primaryAction = false, error, onConfirm, onCancel } = props;
  const modal = useModal(busy ? undefined : onCancel, { wrapTab: primaryAction });
  const titleId = useId();
  return (
    <div className="modal-backdrop confirm-dialog">
      <section ref={modal} className="recall-dialog" role="alertdialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        <ul>
          {points.map(point => <li key={point}>{point}</li>)}
        </ul>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="recall-actions">
          <button type="button" className={primaryAction ? 'settings-button' : undefined} onClick={onCancel} disabled={busy} autoFocus>
            取消
          </button>
          <button
            type="button"
            className={primaryAction ? 'settings-button primary' : 'recall-confirm'}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
