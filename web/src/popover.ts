import { useEffect, useRef, type RefObject } from 'react';
import { composing } from '../../src/contracts/shortcuts';
import { ancestry, focusBack, menuOpeners } from './modal';

// Radio and checkbox items (the emoji picker) are items too.
const ITEMS = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]';
// Arrow keys move between a menu's items, wrapping at the ends (left and right too, for a row of emoji); Home and
// End jump to the ends.
const STEPS: Record<string, (at: number, count: number) => number> = {
  ArrowDown: at => at + 1,
  ArrowUp: at => at - 1,
  ArrowRight: at => at + 1,
  ArrowLeft: at => at - 1,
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
    const near = ancestry(button);
    const menu = box.matches('[role="menu"]') ? box : box.querySelector('[role="menu"]');
    if (menu && button) menuOpeners.set(menu, button);
    // Items that can take focus now: not in a closed (hidden) menu, not disabled (已存入资料, or while busy).
    const items = () => Array.from(box.querySelectorAll<HTMLElement>(ITEMS))
      .filter(item => !item.closest('[hidden]') && !item.matches(':disabled, [aria-disabled="true"]'));
    items()[0]?.focus();
    const keys = (event: KeyboardEvent) => {
      const step = STEPS[event.key];
      const list = items();
      // Only from an item: a field inside the popover keeps its own arrow keys.
      const at = list.indexOf(document.activeElement as HTMLElement);
      if (!step || at < 0) return;
      event.preventDefault();
      list[(step(at, list.length) + list.length) % list.length]?.focus();
    };
    const outside = (event: MouseEvent) => {
      if (!box.contains(event.target as Node)) close.current();
    };
    const escape = (event: KeyboardEvent) => {
      // An Escape that ends an input method's composition belongs to the input method.
      if (event.key !== 'Escape' || composing(event)) return;
      event.stopPropagation();
      // Focus on an item that is about to go goes back to what opened the menu.
      if (box.contains(document.activeElement)) focusBack(button, near);
      close.current();
    };
    box.addEventListener('keydown', keys);
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      box.removeEventListener('keydown', keys);
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
      // A chosen item leaves with the menu (or is hidden with it) and focus falls to the page; hand it back. Focus
      // the user moved elsewhere, or that a dialog took for itself, is left where it is.
      const active = document.activeElement;
      if (!active || active === document.body || (menu?.contains(active) ?? false)) focusBack(button, near);
    };
  }, [root, open]);
}
