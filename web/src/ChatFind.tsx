import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { findOffsets, stepMatch } from './chat-find';
import { composing } from '../../src/contracts/shortcuts';
import { Icon } from './icons';

const ALL_MATCHES = 'chat-find';
const CURRENT_MATCH = 'chat-find-current';

type ChatFindProps = { container: RefObject<HTMLElement | null>; onClose: () => void };

// Searches what the chat shows (rendered Markdown), not the raw message source.
function rangesFor(root: HTMLElement, query: string): Range[] {
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? '';
    for (const start of findOffsets(text, query)) {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + query.trim().length);
      ranges.push(range);
    }
  }
  return ranges;
}

function paint(ranges: Range[], current: number) {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return;
  CSS.highlights.set(ALL_MATCHES, new Highlight(...ranges));
  if (ranges[current]) CSS.highlights.set(CURRENT_MATCH, new Highlight(ranges[current]));
  else CSS.highlights.delete(CURRENT_MATCH);
}

function clearPaint() {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return;
  CSS.highlights.delete(ALL_MATCHES);
  CSS.highlights.delete(CURRENT_MATCH);
}

export function ChatFind({ container, onClose }: ChatFindProps) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [ranges, setRanges] = useState<Range[]>([]);
  const [current, setCurrent] = useState(-1);
  const [revision, setRevision] = useState(0);

  useEffect(() => { input.current?.focus(); return clearPaint; }, []);
  // New and streamed messages change the text under the ranges, so matches are found again on every change.
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const observer = new MutationObserver(() => setRevision(value => value + 1));
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [container]);
  useEffect(() => {
    setCurrent(-1);
  }, [query]);
  useEffect(() => {
    const root = container.current;
    const found = root && query.trim() ? rangesFor(root, query) : [];
    setRanges(found);
    setCurrent(index => (found.length ? Math.min(Math.max(index, 0), found.length - 1) : -1));
  }, [query, container, revision]);
  useEffect(() => {
    paint(ranges, current);
  }, [ranges, current]);
  // Scroll only when the user moves to another match; a refresh while a reply streams must not pull the view back.
  const target = useRef<string>('');
  useEffect(() => {
    const key = `${query}\u0000${current}`;
    if (current < 0 || key === target.current) return;
    target.current = key;
    ranges[current]?.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [ranges, current, query]);

  const step = (direction: 1 | -1) => setCurrent(index => stepMatch(index, ranges.length, direction));
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter or Escape while a Chinese input method is composing belongs to it: it must not jump or close.
    if (composing(event.nativeEvent)) return;
    if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
  };
  const count = query.trim() ? `${ranges.length ? current + 1 : 0} / ${ranges.length}` : '';
  return (
    <div className="chat-find" role="search" aria-label="在聊天中查找">
      <input
        ref={input}
        value={query}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="在聊天中查找"
        aria-label="查找内容"
      />
      <span className="chat-find-count" aria-live="polite">{count}</span>
      <button type="button" onClick={() => step(-1)} disabled={!ranges.length} aria-label="上一个">
        <span className="chat-find-up"><Icon name="chevron"/></span>
      </button>
      <button type="button" onClick={() => step(1)} disabled={!ranges.length} aria-label="下一个">
        <Icon name="chevron"/>
      </button>
      <button type="button" onClick={onClose} aria-label="关闭查找"><Icon name="close"/></button>
    </div>
  );
}
