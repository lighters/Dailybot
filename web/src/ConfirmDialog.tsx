import { useId } from 'react';
import { SettingsButton } from './SettingsButton';
import { SettingsNotice } from './SettingsGroup';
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
        {error && <SettingsNotice error>{error}</SettingsNotice>}
        <div className="recall-actions">
          <SettingsButton onClick={onCancel} disabled={busy} autoFocus>取消</SettingsButton>
          <SettingsButton className={primaryAction ? 'primary' : 'danger'} onClick={onConfirm} busy={busy}>
            {busy ? busyLabel : confirmLabel}
          </SettingsButton>
        </div>
      </section>
    </div>
  );
}
