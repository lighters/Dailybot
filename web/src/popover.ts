import { useEffect, useRef, type RefObject } from 'react';
import { focusBack, menuOpeners } from './modal';

const ITEMS = '[role="menuitem"]';
// Arrow keys move between a menu's items, wrapping at the ends; Home and End jump to the ends.
const STEPS: Record<string, (at: number, count: number) => number> = {
  ArrowDown: at => at + 1,
  ArrowUp: at => at - 1,
  Home: () => 0,
  End: (_at, count) => count - 1,
};

/**
 * Menu behaviour shared by every popover: its first item takes focus on opening, arrow keys move between items, a
 * click outside or Escape closes it, and focus goes back to what opened it. That is the menu's own button
 * (`[aria-haspopup]` inside `root`), or `opener` for a menu opened from elsewhere, such as the rail's avatar menu.
 * Escape goes no further than the menu: the phone drawer or the panel behind it stays.
 */
export function useDismiss(
  root: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: () => void,
  opener?: HTMLElement | null,
): void {
  const close = useRef(onClose);
  close.current = onClose;
  const from = useRef(opener);
  from.current = opener;
  // Only on opening: the parent's onClose changes on every render, and re-running this would pull focus back to the
  // first item.
  useEffect(() => {
    if (!open) return;
    const box = root.current;
    if (!box) return;
    const button = from.current ?? box.querySelector<HTMLElement>('[aria-haspopup]');
    const menu = box.matches('[role="menu"]') ? box : box.querySelector('[role="menu"]');
    if (menu && button) menuOpeners.set(menu, button);
    box.querySelector<HTMLElement>(ITEMS)?.focus();
    const keys = (event: KeyboardEvent) => {
      const step = STEPS[event.key];
      const items = Array.from(box.querySelectorAll<HTMLElement>(ITEMS)).filter(item => !item.closest('[hidden]'));
      // Only from an item: a field inside the popover keeps its own arrow keys.
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (!step || at < 0) return;
      event.preventDefault();
      items[(step(at, items.length) + items.length) % items.length]?.focus();
    };
    const outside = (event: MouseEvent) => {
      if (!box.contains(event.target as Node)) close.current();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      // Focus on an item that is about to go goes back to what opened the menu.
      if (box.contains(document.activeElement)) focusBack(button);
      close.current();
    };
    box.addEventListener('keydown', keys);
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      box.removeEventListener('keydown', keys);
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
      // A chosen item leaves with the menu and focus falls to the page; hand it back. Focus the user moved
      // elsewhere, or that a dialog took for itself, is left where it is.
      if (!document.activeElement || document.activeElement === document.body) focusBack(button);
    };
  }, [root, open]);
}
