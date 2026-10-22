import { useEffect, useRef, useState, type RefObject } from 'react';

// How many open dialogs need each element inert, so the first of two dialogs to close leaves the page under the
// second as it is. Elements that were inert before any dialog opened are never counted or touched.
const holds = new Map<Element, number>();

/**
 * While a modal dialog is open, everything outside it is inert: Tab, clicks and screen readers stay in the dialog,
 * as aria-modal promises but browsers do not enforce. On close, focus goes back to the control that opened it.
 */
export function useModal<T extends HTMLElement = HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  // Read on the first render, before the dialog's own autofocus moves focus inside it. A menu item goes away with its
  // menu, so a dialog opened from one returns focus to the menu's button.
  const [opener] = useState(() => {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    return active?.closest('[role="menu"]')?.parentElement?.querySelector('[aria-haspopup]') ?? active;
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
    return () => {
      for (const element of held) {
        const left = (holds.get(element) ?? 1) - 1;
        if (left > 0) {
          holds.set(element, left);
        } else {
          holds.delete(element);
          element.removeAttribute('inert');
        }
      }
      if (opener instanceof HTMLElement && opener.isConnected && !opener.closest('[inert]')) opener.focus();
    };
  }, [ref, opener]);
  return ref;
}
