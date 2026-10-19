import { useRef } from 'react';
import { Icon } from './icons';
import { useDismiss } from './popover';

type ComposerMenuProps = {
  isMain: boolean;
  open: boolean;
  disabled: boolean;
  onToggle: () => void;
  onClose: () => void;
  onAddFile: () => void;
  onStarters: () => void;
  onDelegate: () => void;
};

export function ComposerMenu(props: ComposerMenuProps) {
  const { open, onClose } = props;
  const root = useRef<HTMLDivElement>(null);
  useDismiss(root, open, onClose);
  const choose = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <div className="composer-menu" ref={root}>
      <button
        type="button"
        className="composer-plus"
        aria-label="添加资料、常用任务或交给助手"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={props.disabled}
        onClick={props.onToggle}
      >
        <Icon name="plus"/>
      </button>
      {open && (
        <div className="composer-menu-list" role="menu">
          <button type="button" role="menuitem" onClick={choose(props.onAddFile)}><Icon name="plus"/>添加资料</button>
          <button type="button" role="menuitem" onClick={choose(props.onStarters)}><Icon name="spark"/>常用任务</button>
          {props.isMain && (
            <button type="button" role="menuitem" onClick={choose(props.onDelegate)}><Icon name="bot"/>交给助手</button>
          )}
        </div>
      )}
    </div>
  );
}
