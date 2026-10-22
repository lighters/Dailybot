import { useEffect, useRef, useState, type RefObject } from 'react';

// How many open dialogs need each element inert, so the first of two dialogs to close leaves the page under the
// second as it is. Elements that were inert before any dialog opened are never counted or touched.
const holds = new Map<Element, number>();
// Open dialogs, newest last: Escape belongs to the newest only (a confirmation opened from 编辑助手 closes alone).
const open: Element[] = [];

/** The control that opened each open menu (popover.ts), for a dialog opened from one of its items. */
export const menuOpeners = new WeakMap<Element, HTMLElement>();

/** Marks where focus goes when the control it should return to has left the page (the rail's open assistant). */
export const FOCUS_FALLBACK = 'data-focus-fallback';

function usable(element: Element | null | undefined): element is HTMLElement {
  return element instanceof HTMLElement && element.isConnected && !element.closest('[inert]');
}

/**
 * Focus goes back to `element`. If it has left the page (an assistant archived or hidden from its own menu), focus
 * goes to the marked fallback rather than falling to the page body.
 */
export function focusBack(element: Element | null | undefined): void {
  const target = usable(element) ? element : document.querySelector(`[${FOCUS_FALLBACK}]`);
  if (usable(target)) target.focus();
}

/**
 * Inside `container`, focus that was on an element which then left the page (removed after a later refresh) moves to
 * the fallback. Runs after each render of the container's owner.
 */
export function useFocusRescue(container: RefObject<HTMLElement | null>): void {
  const last = useRef<Element | null>(null);
  useEffect(() => {
    const box = container.current;
    if (!box) return;
    const track = (event: FocusEvent) => {
      last.current = event.target instanceof Element ? event.target : null;
    };
    box.addEventListener('focusin', track);
    return () => box.removeEventListener('focusin', track);
  }, [container]);
  // A passive effect, so a closing menu (useDismiss's cleanup runs first) hands focus back to its own button before this.
  useEffect(() => {
    const lost = last.current !== null && !last.current.isConnected;
    if (!lost || (document.activeElement && document.activeElement !== document.body)) return;
    last.current = null;
    focusBack(null);
  });
}

/**
 * While a modal dialog is open, everything outside it is inert: Tab, clicks and screen readers stay in the dialog,
 * as aria-modal promises but browsers do not enforce. On close, focus goes back to the control that opened it.
 * With `onEscape`, Escape closes the newest dialog and goes no further, so the panel or drawer behind it stays; an
 * open menu inside the dialog takes Escape first (useDismiss listens on the document, before this on the window).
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
    open.push(dialog);
    // On the window, so Escape works wherever focus is, even on the page body after a click on the backdrop.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || open.at(-1) !== dialog || !escape.current) return;
      event.stopImmediatePropagation();
      escape.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      open.splice(open.indexOf(dialog), 1);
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
