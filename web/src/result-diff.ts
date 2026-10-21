export type ResultLine = { kind: 'same' | 'added' | 'removed'; text: string };
const MAX_COMPARISON_CELLS = 1_000_000;

/** A textual comparison, never a model interpretation of changed facts. Bound memory for very long documents. */
export function compareResultLines(before: string, after: string): ResultLine[] {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const left = a.slice(start, a.length - end);
  const right = b.slice(start, b.length - end);
  const result: ResultLine[] = a.slice(0, start).map(text => ({ kind: 'same', text }));
  if ((left.length + 1) * (right.length + 1) > MAX_COMPARISON_CELLS) {
    result.push(...left.map(text => ({ kind: 'removed' as const, text })));
    result.push(...right.map(text => ({ kind: 'added' as const, text })));
  } else {
    const width = right.length + 1;
    const lengths = new Uint32Array((left.length + 1) * width);
    for (let i = left.length - 1; i >= 0; i--) {
      for (let j = right.length - 1; j >= 0; j--) {
        lengths[i * width + j] = left[i] === right[j]
          ? 1 + lengths[(i + 1) * width + j + 1]
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < left.length || j < right.length) {
      if (i < left.length && j < right.length && left[i] === right[j]) {
        result.push({ kind: 'same', text: left[i++] });
        j++;
      } else if (i < left.length && (j === right.length || lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) {
        result.push({ kind: 'removed', text: left[i++] });
      } else {
        result.push({ kind: 'added', text: right[j++] });
      }
    }
  }
  result.push(...a.slice(a.length - end).map(text => ({ kind: 'same' as const, text })));
  return result;
}
