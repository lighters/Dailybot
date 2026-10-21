import { useCallback, useRef, useState } from 'react';

type Side = 'below' | 'right';
type Anchor = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right' | 'height'>;

const BELOW_GAP = 4;
const BELOW_INSET = 6;
const RIGHT_GAP = 10;

/** Where the tip goes: under a header anchor, inset like its text; beside a rail anchor, centred on it. */
export function tipPosition(anchor: Anchor, side: Side): { top: number; left: number } {
  return side === 'below'
    ? { top: anchor.bottom + BELOW_GAP, left: anchor.left + BELOW_INSET }
    : { top: anchor.top + anchor.height / 2, left: anchor.right + RIGHT_GAP };
}

/**
 * Hover and focus state for one anchor. The tip is fixed to the viewport, so the rail's scrolling list cannot clip
 * it, which is what native titles were for until now.
 */
export function usePresenceTip<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [anchor, setAnchor] = useState<Anchor>();
  const show = useCallback(() => setAnchor(ref.current?.getBoundingClientRect()), []);
  const hide = useCallback(() => setAnchor(undefined), []);
  return { ref, anchor, handlers: { onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide } };
}

type PresenceTipProps = { anchor: Anchor; side: Side; headline: string; detail: string };

/** The visual tip only; what it says is also in the anchor's accessible name or the header's status text. */
export function PresenceTip({ anchor, side, headline, detail }: PresenceTipProps) {
  return (
    <span className={`presence-tip ${side}`} style={tipPosition(anchor, side)} aria-hidden="true">
      <b>{headline}</b>
      <span>{detail}</span>
    </span>
  );
}
