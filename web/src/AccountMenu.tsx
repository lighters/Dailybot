import { useEffect, useRef } from 'react';
import type { ModelStatus } from './ModelStatusNote';
import { Icon } from './icons';

type AccountMenuProps = {
  status: ModelStatus;
  open: boolean;
  showAll: boolean;
  onToggle: () => void;
  onClose: () => void;
  onOpenModels: () => void;
  onOpenDevices: () => void;
  onToggleShowAll: () => void;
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
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open, onClose]);
  const flagged = status.tone === 'simulation' || status.tone === 'failed';
  const choose = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <div className="account" ref={root}>
      {open && (
        <div className="account-menu" role="menu" aria-label="账户与设置">
          <button role="menuitem" className="account-model" onClick={choose(props.onOpenModels)}>
            <Icon name="chip"/>
            <span className="account-menu-label">模型</span>
            {status.text && <span className={`account-menu-status ${status.tone}`}>{status.text}</span>}
          </button>
          <button role="menuitem" onClick={choose(props.onOpenDevices)}>
            <Icon name="phone"/>
            <span className="account-menu-label">在手机上使用</span>
          </button>
          <button role="menuitem" aria-pressed={props.showAll} onClick={choose(props.onToggleShowAll)}>
            <Icon name="archive"/>
            <span className="account-menu-label">{props.showAll ? '只显示活跃的助手' : '显示隐藏与归档的助手'}</span>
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
