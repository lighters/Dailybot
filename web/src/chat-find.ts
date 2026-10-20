// Offsets must index the original text, so a fold that changes the length falls back to plain lower-casing.
function fold(text: string): string {
  const folded = text.normalize('NFKC').toLowerCase();
  return folded.length === text.length ? folded : text.toLowerCase();
}

/** Start offsets of every match of `query` in `text`, ignoring case and full-width forms. */
export function findOffsets(text: string, query: string): number[] {
  const needle = fold(query.trim());
  if (!needle) return [];
  const haystack = fold(text);
  const offsets: number[] = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
    offsets.push(at);
  }
  return offsets;
}

/** The next (+1) or previous (-1) match, wrapping around; -1 when there is none. */
export function stepMatch(current: number, total: number, direction: 1 | -1): number {
  if (total === 0) return -1;
  return (current + direction + total) % total;
}
