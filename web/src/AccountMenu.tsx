import { useRef } from 'react';
import type { ModelStatus } from './ModelStatusNote';
import { Icon } from './icons';
import { useDismiss } from './popover';
import type { SettingsSectionId } from './SettingsDialog';

type AccountMenuProps = {
  status: ModelStatus;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onOpenSettings: (section: SettingsSectionId) => void;
};

// The button flags only states that need the user: no model, or a model that just failed.
function dotLabel(status: ModelStatus): string {
  if (status.tone === 'simulation') return '，模型未连接';
  if (status.tone === 'failed') return '，模型最近回复失败';
  return '';
}

export function AccountMenu(props: AccountMenuProps) {
  const { status, open, onClose } = props;
  const root = useRef<HTMLDivElement>(null);
  useDismiss(root, open, onClose);
  const flagged = status.tone === 'simulation' || status.tone === 'failed';
  const open_ = (section: SettingsSectionId) => () => {
    onClose();
    props.onOpenSettings(section);
  };
  return (
    <div className="account" ref={root}>
      {open && (
        <div className="account-menu" role="menu" aria-label="账户与设置">
          <button role="menuitem" className="account-model" onClick={open_('usage')}>
            <Icon name="chip"/>
            <span className="account-menu-label">模型</span>
            {status.text && <span className={`account-menu-status ${status.tone}`}>{status.text}</span>}
          </button>
          <button role="menuitem" onClick={open_('general')}>
            <Icon name="phone"/>
            <span className="account-menu-label">在手机上使用</span>
          </button>
          <button role="menuitem" onClick={open_('general')}>
            <Icon name="sliders"/>
            <span className="account-menu-label">设置…</span>
          </button>
        </div>
      )}
      <button
        className="account-button"
        aria-label={`账户与设置${dotLabel(status)}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={props.onToggle}
      >
        <Icon name="user"/>
        {flagged && <span className={`account-dot ${status.tone}`}/>}
      </button>
    </div>
  );
}
