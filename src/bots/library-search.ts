export const LIBRARY_SEARCH_QUERY_MAX = 200;

const SNIPPET_LENGTH = 300;
const SNIPPET_STEP = 96;
const TITLE_WEIGHT = 3;

export interface LibraryDoc {
  noteId: string;
  revision: number;
  title: string;
  content: string;
}

export interface LibraryPassage {
  noteId: string;
  revision: number;
  title: string;
  snippet: string;
  offset: number;
}

export interface SearchLibraryResult extends LibraryPassage {
  /** A separate hit on the same terms. Ranking cannot decide which account is authoritative. */
  alsoCheck?: LibraryPassage;
  matchLocation: 'title' | 'content' | 'both';
  score: number;
}

export function tokenizeSearchQuery(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];

  const tokens = new Set<string>();
  const latin = normalized.match(/[a-z0-9]+/gu);
  if (latin) {
    for (const w of latin) {
      tokens.add(w);
    }
  }

  const cjkSequences = normalized.match(/[\p{Script=Han}]+/gu);
  if (cjkSequences) {
    for (const seq of cjkSequences) {
      const characters = Array.from(seq);
      if (characters.length === 1) {
        tokens.add(seq);
      } else {
        for (let i = 0; i < characters.length - 1; i++) {
          tokens.add(characters[i] + characters[i + 1]);
        }
      }
    }
  }

  return Array.from(tokens);
}

function countOccurrences(text: string, token: string): number {
  if (!token) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = text.indexOf(token, pos)) !== -1) {
    count++;
    pos += 1;
  }
  return count;
}

// Keep offsets in the original UTF-16 text, as used by library_read. Case folding can change string length.
function passage(content: string, start: number) {
  const offset = start + Number(/[\uDC00-\uDFFF]/u.test(content.charAt(start)));
  let end = Math.min(content.length, start + SNIPPET_LENGTH);
  if (end < content.length && /[\uDC00-\uDFFF]/u.test(content.charAt(end))) end -= 1;
  return { offset, snippet: content.slice(offset, end) };
}

// Explicit time labels help order equally relevant passages, never establish that one supersedes another.
const older = /上周|上期|上次|历史|旧[稿案版]|旧方案|原方案|已废弃|已作废|此前|原定/u;
const newer = /本周|本期|本次|新[稿案版]|新方案|最新|最终|现行|改为|定稿|本日/u;

function timeHint(text: string) {
  return Number(newer.test(text)) - Number(older.test(text));
}

function matchingPassages(doc: LibraryDoc, terms: string[], preferOld: boolean) {
  const { noteId, revision, title, content } = doc;
  const candidates = [];
  const lastStart = Math.max(0, content.length - SNIPPET_LENGTH);
  for (let start = 0; ; start = Math.min(lastStart, start + SNIPPET_STEP)) {
    const excerpt = { noteId, revision, title, ...passage(content, start) };
    const lower = excerpt.snippet.toLowerCase();
    const matched: string[] = [];
    let first = lower.length;
    let last = 0;
    for (const term of terms) {
      const at = lower.indexOf(term);
      if (at < 0) continue;
      matched.push(term);
      first = Math.min(first, at);
      last = Math.max(last, at + term.length);
    }
    const distance = Math.abs(first + last - lower.length);
    const hint = timeHint(lower.slice(Math.max(0, first - 36), last + 36)) || timeHint(title);
    candidates.push({ excerpt, count: matched.length, terms: matched.join(' '), hint: preferOld ? -hint : hint, distance });
    if (!terms.length || start === lastStart) break;
  }
  candidates.sort((a, b) => b.count - a.count || b.hint - a.hint || a.distance - b.distance);
  const best = candidates[0];
  const another = candidates.find(({ terms, excerpt }) => {
    if (!terms || terms !== best.terms || excerpt === best.excerpt) return false;
    // Windows may overlap. Only count terms entirely outside the first quotation.
    const delta = best.excerpt.offset - excerpt.offset;
    const extra = delta > 0 ? excerpt.snippet.slice(0, delta)
      : excerpt.snippet.slice(Math.max(0, delta + best.excerpt.snippet.length));
    const lower = extra.toLowerCase();
    return terms.split(' ').every(term => lower.includes(term));
  });
  return { best: best.excerpt, terms: best.terms, hint: best.hint, another: another?.excerpt };
}

export function searchLibrary(docs: LibraryDoc[], query: string, limit = 5): SearchLibraryResult[] {
  const tokens = tokenizeSearchQuery(query);
  if (!tokens.length) return [];

  const preferOld = timeHint(query) < 0;
  const ranked = docs.flatMap(doc => {
    const title = doc.title.toLowerCase();
    const content = doc.content.toLowerCase();
    const bodyTerms: string[] = [];
    let coverage = 0;
    let titleHits = 0;
    let bodyHits = 0;
    for (const term of tokens) {
      const inTitle = countOccurrences(title, term);
      const inBody = countOccurrences(content, term);
      if (inBody) bodyTerms.push(term);
      if (inTitle || inBody) coverage++;
      titleHits += inTitle;
      bodyHits += inBody;
    }
    if (!coverage) return [];
    const { best, hint, another, terms } = matchingPassages(doc, bodyTerms, preferOld);
    // A repeated term can break a tie, but never outweigh another matched term or an explicit time label.
    const frequency = TITLE_WEIGHT * titleHits + bodyHits;
    const score = coverage + (1 + hint + frequency / (1 + frequency)) / 3;
    const matchLocation: SearchLibraryResult['matchLocation'] = titleHits ? (bodyHits ? 'both' : 'title') : 'content';
    return [{ best, score, matchLocation, terms, another }];
  });

  ranked.sort((a, b) => b.score - a.score);
  return ranked.slice(0, Math.min(10, Math.max(1, limit))).map(({ best, score, matchLocation, terms, another }) => {
    const alsoCheck = another ?? ranked.find(other => other.best !== best && terms && other.terms === terms)?.best;
    return { ...best, score, matchLocation, ...(alsoCheck ? { alsoCheck } : {}) };
  });
}
