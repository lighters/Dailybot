import { useEffect, type RefObject } from 'react';

// How many open dialogs need each element inert, so the first of two dialogs to close leaves the page under the
// second as it is. Elements that were inert before any dialog opened are never counted or touched.
const holds = new Map<Element, number>();

/**
 * While a modal dialog is open, everything outside it is inert: Tab, clicks and screen readers stay in the dialog,
 * as aria-modal promises but browsers do not enforce.
 */
export function useInertOutside(ref: RefObject<HTMLElement | null>) {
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
    };
  }, [ref]);
}
