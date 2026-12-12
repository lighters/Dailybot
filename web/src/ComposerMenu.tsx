import { useRef, type RefObject } from 'react';
import { Icon, type IconName } from './icons';
import { useDismiss } from './popover';

type ComposerMenuProps = {
  // The + itself, for the tools it opens to hand focus back to.
  plusRef?: RefObject<HTMLButtonElement | null>;
  isMain: boolean;
  open: boolean;
  disabled: boolean;
  onToggle: () => void;
  onClose: () => void;
  onAddFile: () => void;
  onSources?: () => void;
  onStarters: () => void;
  onDelegate: () => void;
};

type MenuItemProps = { icon: IconName; label: string; hint: string; onClick: () => void };

function MenuItem({ icon, label, hint, onClick }: MenuItemProps) {
  return (
    <button type="button" role="menuitem" onClick={onClick}>
      <Icon name={icon}/>
      <span className="menu-text"><strong>{label}</strong><small>{hint}</small></span>
    </button>
  );
}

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
        ref={props.plusRef}
        type="button"
        className="composer-plus"
        aria-label={props.onSources
          ? props.isMain ? '添加资料、常用任务或交给助手，也可引用应用资料' : '添加资料、常用任务或引用应用资料'
          : '添加资料、常用任务或交给助手'}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={props.disabled}
        onClick={props.onToggle}
      >
        <Icon name="plus"/>
      </button>
      {open && (
        <div className="composer-menu-list" role="menu">
          <MenuItem icon="plus" label="添加资料" hint="PDF、Word 或文本" onClick={choose(props.onAddFile)}/>
          {props.onSources && (
            <MenuItem icon="link" label="引用应用资料" hint="输入 @ 选择仓库、群或文档" onClick={choose(props.onSources)}/>
          )}
          <MenuItem icon="spark" label="常用任务" hint="按这个助手的职责起步" onClick={choose(props.onStarters)}/>
          {props.isMain && <MenuItem icon="bot" label="交给助手" hint="让专业助手负责一部分" onClick={choose(props.onDelegate)}/>}
        </div>
      )}
    </div>
  );
}
