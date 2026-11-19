import { useId, type ReactNode } from 'react';

interface SettingsGroupProps {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  padded?: boolean;
  description?: string;
  focusGroup?: string;
}

export function SettingsGroup({ title, children, footer, padded, description, focusGroup }: SettingsGroupProps) {
  const headingId = useId();
  return (
    <section className="settings-group settings-row-group" aria-labelledby={headingId} data-group={focusGroup}>
      <h3 id={headingId} tabIndex={focusGroup ? -1 : undefined}>{title}</h3>
      {description && <p className="settings-note">{description}</p>}
      <div className={padded ? 'settings-card settings-card-padded' : 'settings-card'}>{children}</div>
      {footer}
    </section>
  );
}

interface SettingsRowProps {
  title?: string;
  description?: ReactNode;
  leading?: ReactNode;
  className?: string;
  descriptionId?: string;
  warning?: boolean;
  inlineControl?: boolean;
  children?: ReactNode;
}

export function SettingsRow({ title, description, descriptionId, warning, inlineControl, leading, className, children }: SettingsRowProps) {
  const classes = ['settings-row', inlineControl && 'settings-switch-row', className].filter(Boolean).join(' ');
  return (
    <div className={classes}>
      {leading}
      <div className="settings-row-text">
        {title && <strong>{title}</strong>}
        {description && <small id={descriptionId} className={warning ? 'settings-warning' : undefined}>{description}</small>}
      </div>
      {children && <div className="settings-row-control">{children}</div>}
    </div>
  );
}

export function SettingsNotice({ children, error, className = '' }: { children: ReactNode; error?: boolean; className?: string }) {
  return (
    <p
      className={`settings-notice ${error ? 'error' : 'settings-note'} ${className}`.trim()}
      role={error ? 'alert' : 'status'}
      aria-live={error ? undefined : 'polite'}
    >
      {children}
    </p>
  );
}

export function SettingsStatus({ state, children }: {
  state: 'connected' | 'needs_reauth' | 'disconnected' | 'pending' | 'unconfigured';
  children: ReactNode;
}) {
  return <span className={`settings-state-tag connection-status ${state}`}>{children}</span>;
}
