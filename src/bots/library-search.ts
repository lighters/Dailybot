export const LIBRARY_SEARCH_QUERY_MAX = 200;

export interface LibraryDoc {
  noteId: string;
  revision: number;
  title: string;
  content: string;
}

export interface SearchLibraryResult {
  noteId: string;
  revision: number;
  title: string;
  snippet: string;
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
      if (seq.length === 1) {
        tokens.add(seq);
      } else {
        for (let i = 0; i < seq.length - 1; i++) {
          tokens.add(seq.slice(i, i + 2));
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

function extractSnippet(content: string, tokens: string[]): string {
  if (!content) return '';
  const lower = content.toLowerCase();
  let firstIndex = -1;

  for (const token of tokens) {
    const idx = lower.indexOf(token);
    if (idx !== -1 && (firstIndex === -1 || idx < firstIndex)) {
      firstIndex = idx;
    }
  }

  const targetLength = 300;
  if (firstIndex === -1) {
    return content.slice(0, targetLength);
  }

  let start = Math.max(0, firstIndex - 100);
  let end = Math.min(content.length, start + targetLength);
  if (end - start < targetLength) {
    start = Math.max(0, end - targetLength);
  }
  return content.slice(start, end);
}

export function searchLibrary(
  docs: LibraryDoc[],
  query: string,
  limit = 5
): SearchLibraryResult[] {
  const effectiveLimit = Math.min(10, Math.max(1, limit));
  const tokens = tokenizeSearchQuery(query);
  if (tokens.length === 0) return [];

  const scored: SearchLibraryResult[] = [];

  for (const doc of docs) {
    const lowerTitle = doc.title.toLowerCase();
    const lowerContent = doc.content.toLowerCase();

    let titleHits = 0;
    let contentHits = 0;

    for (const token of tokens) {
      titleHits += countOccurrences(lowerTitle, token);
      contentHits += countOccurrences(lowerContent, token);
    }

    const score = titleHits * 3 + contentHits;
    if (score > 0) {
      const snippet = extractSnippet(doc.content, tokens);
      scored.push({
        noteId: doc.noteId,
        revision: doc.revision,
        title: doc.title,
        snippet,
        score,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, effectiveLimit);
}
