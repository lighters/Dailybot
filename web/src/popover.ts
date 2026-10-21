import { useEffect, type RefObject } from 'react';

/** Closes an open popover on a click outside `root` or on Escape. */
export function useDismiss(root: RefObject<HTMLElement | null>, open: boolean, onClose: () => void): void {
  // A menu button's items take focus when it opens, so the keyboard reaches them wherever they sit in the page. Only on
  // opening: the parent's onClose changes on every render, and re-running this would pull focus back to the first item.
  useEffect(() => {
    if (open) root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [root, open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Focus on an item that is about to go goes back to the button that opened the menu.
      if (root.current?.contains(document.activeElement)) root.current.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
      onClose();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [root, open, onClose]);
}
