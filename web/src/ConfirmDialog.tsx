import { useId } from 'react';
import { useModal } from './modal';

type ConfirmDialogProps = {
  title: string;
  /** What happens and what stays, one line each. */
  points: readonly string[];
  confirmLabel: string;
  busyLabel: string;
  busy: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
};

/** Asks before a destructive action, in the page: desktop web views may not show window.confirm. */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const { title, points, confirmLabel, busyLabel, busy, error, onConfirm, onCancel } = props;
  const modal = useModal();
  const titleId = useId();
  return (
    <div className="modal-backdrop confirm-dialog">
      <section
        ref={modal}
        className="recall-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          // Stopped here so the app's own Escape does not also close the phone drawer or the panel behind.
          event.stopPropagation();
          if (!busy) onCancel();
        }}
      >
        <h2 id={titleId}>{title}</h2>
        <ul>
          {points.map(point => <li key={point}>{point}</li>)}
        </ul>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="recall-actions">
          <button type="button" onClick={onCancel} disabled={busy}>取消</button>
          <button type="button" className="recall-confirm" onClick={onConfirm} disabled={busy} autoFocus>
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
