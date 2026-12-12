import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { composing } from '../../src/contracts/shortcuts';

/**
 * An Escape the page acts on. One that ends an input method's composition (新建助手, the find bar, a card's editor)
 * belongs to the input method and closes nothing. Every Escape handler goes through this.
 */
export function isEscape(event: { key: string; isComposing?: boolean; keyCode?: number }): boolean {
  return event.key === 'Escape' && !composing(event);
}

/**
 * A field's own Escape (聊天内查找, the edit in a confirmation card) ends what the field belongs to and goes no further:
 * React handles it before the window, so the panel or drawer behind stays. Returns whether it was taken.
 */
export function escapeField(event: ReactKeyboardEvent, close: () => void): boolean {
  if (!isEscape(event.nativeEvent)) return false;
  event.preventDefault();
  event.stopPropagation();
  close();
  return true;
}

// How many open dialogs need each element inert, so the first of two dialogs to close leaves the page under the
// second as it is. Elements that were inert before any dialog opened are never counted or touched.
const holds = new Map<Element, number>();
// Open dialogs, newest last: Escape belongs to the newest only (a confirmation opened from 编辑助手 closes alone).
const open: Element[] = [];

/** The control that opened each open menu (popover.ts), for a dialog opened from one of its items. */
export const menuOpeners = new WeakMap<Element, HTMLElement>();

/**
 * Marks where focus can go when the control it should return to has left the page: the assistant open in the rail,
 * and in the chat the composer (value "pointer") or, on a touch screen, the conversation itself (value "touch"), since
 * focusing a text field there pops up the on-screen keyboard. The one nearest to where the control was, and on screen,
 * is used (focusBack).
 */
const FOCUS_FALLBACK = 'data-focus-fallback';
// What Tab stops on inside a dialog that wraps Tab (useModal's wrapTab).
const TAB_STOPS = 'button:not(:disabled),select:not(:disabled),a[href],summary,[tabindex="0"]';

function fallbacks(): string {
  const skip = window.matchMedia('(pointer: coarse)').matches ? 'pointer' : 'touch';
  return `[${FOCUS_FALLBACK}]:not([${FOCUS_FALLBACK}="${skip}"])`;
}

function usable(element: Element | null | undefined): element is HTMLElement {
  return element instanceof HTMLElement && element.isConnected && !element.closest('[inert]');
}

// The phone drawer slides off screen rather than hiding, so an item in the closed drawer is still focusable.
function onScreen(element: Element): boolean {
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.right > 0 && box.left < window.innerWidth && box.bottom > 0 && box.top < window.innerHeight;
}

/** Whether a modal dialog is open: it keeps the keyboard, so the page's shortcuts wait until it closes. */
export function dialogOpen(): boolean {
  return open.length > 0;
}

/**
 * For a part of the page that takes focus but leaves the rest usable (the panel beside the chat): when it goes away
 * and focus has fallen to the page, focus goes back to the control that opened it, or to `fallback` when that control
 * has gone or sits off screen (an entry in the closed phone drawer). Focus the reader moved elsewhere stays there.
 */
export function useFocusReturn(fallback: string): void {
  // Read on the first render, before the part takes focus.
  const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement));
  useEffect(() => () => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const target = usable(opener) && onScreen(opener) ? opener : document.querySelector<HTMLElement>(fallback);
    target?.focus({ preventScroll: true });
  }, [opener, fallback]);
}

/** `element` and its ancestors, read while it is on the page, to find what was near it after it has gone. */
export function ancestry(element: Element | null | undefined): Element[] {
  const path: Element[] = [];
  for (let node = element ?? null; node; node = node.parentElement) path.push(node);
  return path;
}

/**
 * Focus goes back to `element`. If it has left the page (an assistant archived or hidden from its own menu, a
 * recalled message), focus goes to the fallback nearest to where it was (`near`: its ancestry while on the page):
 * the composer (or the conversation on a touch screen) for a chat message, the open assistant in the rail; never the
 * page body or an item off screen.
 */
export function focusBack(element: Element | null | undefined, near: readonly Element[] = []): void {
  if (usable(element) && onScreen(element) && element.checkVisibility()) {
    element.focus();
    return;
  }
  const selector = fallbacks();
  for (const scope of [...near.filter(node => node.isConnected), document.documentElement]) {
    const target = Array.from(scope.querySelectorAll(selector)).find(item => usable(item) && onScreen(item) && item.checkVisibility());
    if (usable(target)) {
      target.focus();
      return;
    }
  }
}

/**
 * Inside `container`, focus that was on an element which then left the page (removed after a later refresh) moves to
 * the nearest fallback. Focus the reader moved out of the container is theirs: it is not pulled back in.
 */
export function useFocusRescue(container: RefObject<HTMLElement | null>): void {
  const last = useRef<Element | null>(null);
  useEffect(() => {
    const box = container.current;
    if (!box) return;
    const track = (event: FocusEvent) => {
      last.current = event.target instanceof Element ? event.target : null;
    };
    // Focus that moved out of the container, or to nothing (a click on a blank part of the page), is the reader's.
    // A browser may also report focus leaving an element that is being removed; that one is kept, so the rescue
    // below still runs, and is told apart by still being on the page once the removal is done.
    const leave = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Node && box.contains(next)) return;
      const left = event.target;
      queueMicrotask(() => {
        if (left instanceof Element && left.isConnected && last.current === left) last.current = null;
      });
    };
    box.addEventListener('focusin', track);
    box.addEventListener('focusout', leave);
    return () => {
      box.removeEventListener('focusin', track);
      box.removeEventListener('focusout', leave);
    };
  }, [container]);
  // A passive effect, so a closing menu (useDismiss's cleanup runs first) hands focus back to its own button before this.
  useEffect(() => {
    const lost = last.current !== null && !last.current.isConnected;
    if (!lost || (document.activeElement && document.activeElement !== document.body)) return;
    last.current = null;
    focusBack(null, ancestry(container.current));
  });
}

/** Parts of the page opened from a menu item, and the control that opened the menu: focus goes back to it on Escape. */
type EscapeReturn = { from: readonly RefObject<HTMLElement | null>[]; to: RefObject<HTMLElement | null> };

/**
 * Escape for the page itself, the last layer: it closes the panel, the phone drawer and what the composer's + opened.
 * The layers above take it first: an open menu stops it on the document (useDismiss), a field on its own keydown
 * (escapeField), and while a dialog is open it is the dialog's. When focus is in one of `back.from`, which go away
 * with this Escape, it goes to `back.to` first.
 */
export function usePageEscape(onEscape: () => void, back?: EscapeReturn): void {
  const escape = useRef(onEscape);
  escape.current = onEscape;
  const returns = useRef(back);
  returns.current = back;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isEscape(event) || open.length > 0) return;
      const active = document.activeElement;
      const parts = returns.current;
      if (active && parts?.from.some(part => part.current?.contains(active))) parts.to.current?.focus();
      escape.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** A loading dialog and the surface replacing it must share the opener that launched the interaction. */
export function modalOpener() {
  if (typeof document === 'undefined') return null;
  const active = document.activeElement;
  const menu = active?.closest('[role="menu"]');
  if (!menu) return active;
  return menuOpeners.get(menu) ?? menu.parentElement?.querySelector('[aria-haspopup]') ?? active;
}

/**
 * While a modal dialog is open, everything outside it is inert: Tab, clicks and screen readers stay in the dialog,
 * as aria-modal promises but browsers do not enforce. On close, focus goes back to the control that opened it.
 * With `onEscape`, Escape closes the newest dialog and goes no further, so the panel or drawer behind it stays; an
 * open menu inside the dialog takes Escape first (useDismiss listens on the document, before this on the window).
 * Past the last control Tab leaves for the browser itself, as with a native <dialog>; with `wrapTab` it goes round
 * to the first control instead (and Shift+Tab from the first, or from the dialog itself, to the last).
 */
export function useModal<T extends HTMLElement = HTMLElement>(
  onEscape?: () => void,
  { wrapTab = false, returnTo }: { wrapTab?: boolean; returnTo?: Element | null } = {},
): RefObject<T | null> {
  const ref = useRef<T>(null);
  const escape = useRef(onEscape);
  escape.current = onEscape;
  // Read on the first render, before the dialog's own autofocus moves focus inside it. A menu item goes away with its
  // menu, so a dialog opened from one returns focus to whatever opened the menu.
  const [opener] = useState(() => returnTo ?? modalOpener());
  const [near] = useState(() => ancestry(opener));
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
    // Closing a drawer can restore its opener after React's autofocus; the newly opened dialog owns focus now.
    if (!dialog.contains(document.activeElement)) {
      const first = dialog.querySelector<HTMLElement>('[autofocus]')
        ?? dialog.querySelector<HTMLElement>('input:not(:disabled),textarea:not(:disabled)')
        ?? dialog.querySelector<HTMLElement>(TAB_STOPS);
      first?.focus({ preventScroll: true });
    }
    // On the window, so Escape works wherever focus is, even on the page body after a click on the backdrop.
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isEscape(event) || open.at(-1) !== dialog || !escape.current) return;
      event.stopImmediatePropagation();
      escape.current();
    };
    window.addEventListener('keydown', onKey);
    const onTab = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Tab' || open.at(-1) !== dialog) return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(TAB_STOPS)).filter(item => item.checkVisibility());
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) return;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    if (wrapTab) dialog.addEventListener('keydown', onTab);
    return () => {
      window.removeEventListener('keydown', onKey);
      dialog.removeEventListener('keydown', onTab);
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
      focusBack(opener, near);
    };
  }, [ref, opener, near, wrapTab]);
  return ref;
}
