import { useRef } from 'react';
import type { ModelStatus } from './ModelStatusNote';
import { Icon } from './icons';
import { useDismiss } from './popover';
import type { SettingsSectionId } from './settings-hash';
import type { Theme } from './theme';

type AccountMenuProps = {
  status: ModelStatus;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onOpenSettings: (section: SettingsSectionId) => void;
  labelled?: boolean;
  theme?: Theme;
  onTheme?: (theme: Theme) => void;
};

// The button flags only states that need user attention: no model, unavailable service, or live failure.
function dotLabel(status: ModelStatus): string {
  if (status.tone === 'unconfigured') return '，未连接模型服务';
  if (status.tone === 'unavailable') return '，模型服务暂不可用';
  if (status.tone === 'simulation') return '，当前为开发模拟模式';
  if (status.tone === 'failed') return '，模型最近回复失败';
  return '';
}

export function AccountMenu(props: AccountMenuProps) {
  const { status, open, onClose } = props;
  const root = useRef<HTMLDivElement>(null);
  useDismiss(root, open, onClose);
  const flagged =
    status.tone === 'unconfigured' ||
    status.tone === 'unavailable' ||
    status.tone === 'simulation' ||
    status.tone === 'failed';
  const open_ = (section: SettingsSectionId) => () => {
    onClose();
    props.onOpenSettings(section);
  };
  return (
    <div className="account" ref={root}>
      {open && (
        <div className="account-menu" role="menu" aria-label="账户与设置">
          <button role="menuitem" onClick={open_('general')}>
            <Icon name="sliders"/>
            <span className="account-menu-label">设置…</span>
          </button>
          {props.onTheme && <button role="menuitem" onClick={() => {
            props.onTheme?.(props.theme === 'dark' ? 'light' : 'dark');
            onClose();
          }}>
            <Icon name="sun"/>
            <span className="account-menu-label">{props.theme === 'dark' ? '切换浅色' : '切换深色'}</span>
          </button>}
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
        {props.labelled && <span className="rail-label">账户与设置</span>}
        {flagged && <span className={`account-dot ${status.tone}`}/>}
      </button>
    </div>
  );
}
