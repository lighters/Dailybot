import { useEffect, useRef, useState, type RefObject } from 'react';

// How many open dialogs need each element inert, so the first of two dialogs to close leaves the page under the
// second as it is. Elements that were inert before any dialog opened are never counted or touched.
const holds = new Map<Element, number>();

/** The control that opened each open menu (popover.ts), for a dialog opened from one of its items. */
export const menuOpeners = new WeakMap<Element, HTMLElement>();

/** Focus goes back to `element` if it is still on the page and not under a dialog. */
export function focusBack(element: Element | null | undefined): void {
  if (element instanceof HTMLElement && element.isConnected && !element.closest('[inert]')) element.focus();
}

/**
 * While a modal dialog is open, everything outside it is inert: Tab, clicks and screen readers stay in the dialog,
 * as aria-modal promises but browsers do not enforce. On close, focus goes back to the control that opened it.
 * With `onEscape`, Escape closes the dialog and goes no further, so the panel or drawer behind it stays.
 */
export function useModal<T extends HTMLElement = HTMLElement>(onEscape?: () => void): RefObject<T | null> {
  const ref = useRef<T>(null);
  const escape = useRef(onEscape);
  escape.current = onEscape;
  // Read on the first render, before the dialog's own autofocus moves focus inside it. A menu item goes away with its
  // menu, so a dialog opened from one returns focus to whatever opened the menu.
  const [opener] = useState(() => {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    const menu = active?.closest('[role="menu"]');
    if (!menu) return active;
    return menuOpeners.get(menu) ?? menu.parentElement?.querySelector('[aria-haspopup]') ?? active;
  });
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const held: Element[] = [];
    for (let node: HTMLElement | null = dialog; node?.parentElement; node = node.parentElement) {
      for (const sibling of Array.from(node.parentElement.children)) {
        if (sibling === node || (sibling.hasAttribute('inert') && !holds.has(sibling))) continue;
        holds.set(sibling, (holds.get(sibling) ?? 0) + 1);
        sibling.setAttribute('inert', '');
        held.push(sibling);
      }
      if (node.parentElement === document.body) break;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !escape.current) return;
      event.stopPropagation();
      escape.current();
    };
    dialog.addEventListener('keydown', onKey);
    return () => {
      dialog.removeEventListener('keydown', onKey);
      for (const element of held) {
        const left = (holds.get(element) ?? 1) - 1;
        if (left > 0) {
          holds.set(element, left);
        } else {
          holds.delete(element);
          element.removeAttribute('inert');
        }
      }
      focusBack(opener);
    };
  }, [ref, opener]);
  return ref;
}
