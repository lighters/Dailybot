import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { BotDefinition } from '../../src/contracts/domain';
import { railMenuItems, type RailAction } from './bot-list';
import { ConfirmDialog } from './ConfirmDialog';
import { Icon, type IconName } from './icons';
import { useDismiss } from './popover';
import { botLink } from './shell';
import { copyText, type CopyState } from './TaskArtifacts';

const COPY_FEEDBACK_MS = 1500;
// Kept this far from the window's edges when the menu would spill over them.
const EDGE = 8;

const ICONS: Record<RailAction, IconName> = {
  pin: 'pin', unpin: 'pin', 'copy-link': 'link', hide: 'hide', show: 'hide', archive: 'archive', restore: 'undo',
};
const COPY_LABELS: Record<Exclude<CopyState, 'idle'>, string> = { copied: '已复制链接', failed: '复制失败' };

export type MenuPoint = { x: number; y: number };

type RailMenuProps = {
  bot: BotDefinition;
  name: string;
  point: MenuPoint;
  canCopy: boolean;
  onAction: (action: RailAction) => void;
  onClose: () => void;
};

/** An assistant's right-click menu in the rail, fixed at the pointer and kept inside the window. */
export function RailMenu({ bot, name, point, canCopy, onAction, onClose }: RailMenuProps) {
  const root = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState(point);
  const [copy, setCopy] = useState<CopyState>('idle');
  useDismiss(root, true, onClose);
  useLayoutEffect(() => {
    const box = root.current?.getBoundingClientRect();
    if (!box) return;
    setPlace({
      x: Math.max(EDGE, Math.min(point.x, window.innerWidth - box.width - EDGE)),
      y: Math.max(EDGE, Math.min(point.y, window.innerHeight - box.height - EDGE)),
    });
  }, [point]);
  // Placed once at the pointer; a window that changes size would leave it over the wrong place.
  useEffect(() => {
    window.addEventListener('resize', onClose);
    return () => window.removeEventListener('resize', onClose);
  }, [onClose]);
  useEffect(() => {
    if (copy === 'idle') return;
    const timer = window.setTimeout(onClose, COPY_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [copy, onClose]);
  async function choose(action: RailAction) {
    if (action !== 'copy-link') return onAction(action);
    setCopy(await copyText(navigator.clipboard, botLink(location, bot.botId)));
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      // Only the menu goes; the phone drawer and the panel behind it stay.
      event.stopPropagation();
      onClose();
      return;
    }
    const items = Array.from(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
    if (next === undefined || !items.length) return;
    event.preventDefault();
    items[(next + items.length) % items.length]?.focus();
  }
  return (
    <div
      ref={root}
      className="rail-menu"
      role="menu"
      aria-label={`${name} 的操作`}
      style={{ left: place.x, top: place.y }}
      onKeyDown={onKeyDown}
      onContextMenu={event => event.preventDefault()}
    >
      {railMenuItems(bot, canCopy).map(item => (
        <button
          key={item.action}
          role="menuitem"
          className={item.danger ? 'rail-menu-danger' : undefined}
          onClick={() => void choose(item.action)}
        >
          <Icon name={ICONS[item.action]}/>
          <span>{item.action === 'copy-link' && copy !== 'idle' ? COPY_LABELS[copy] : item.label}</span>
        </button>
      ))}
    </div>
  );
}

type ArchiveBotDialogProps = { name: string; busy: boolean; error?: string; onConfirm: () => void; onCancel: () => void };

const ARCHIVE_POINTS = [
  '它会停止接收新任务，正在进行的任务会被取消。',
  '聊天记录保留；在设置里打开“显示隐藏与归档的助手”后可以恢复。',
];

export function ArchiveBotDialog({ name, ...rest }: ArchiveBotDialogProps) {
  return (
    <ConfirmDialog title={`归档“${name}”？`} points={ARCHIVE_POINTS} confirmLabel="归档" busyLabel="正在归档…" {...rest}/>
  );
}
