// Release notes are plain text: the update window shows them as a list, and clients older than that window show
// the same body in a native dialog that cannot render markdown.
const NOTES_HEADING = '本次更新';
const BULLET = '· ';
const TITLE_SEPARATOR = '：';
const CHANGES_LINK_LABEL = '完整更新记录：';
const NO_HIGHLIGHTS = '这一版没有新的功能，只有修复和整理。';
const CHANGES_DIR = 'changes/';
const CHANGES_INDEX = 'index.html';

export interface ChangeEntry {
  file: string;
  title: string;
  summary: string;
}

const ENTRY = /<a href="([^"]+\.html)">([\s\S]*?)<\/a>\s*<p>([\s\S]*?)<\/p>/gu;
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

// Entry text may carry <code> or entities; the notes are plain text, so keep only the words.
function plain(html: string): string {
  return html
    .replace(/<[^>]+>/gu, '')
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/gu, entity => ENTITIES[entity] ?? entity)
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The entries of changes/index.html, newest first as the page lists them. */
export function changeEntries(indexHtml: string): ChangeEntry[] {
  return [...indexHtml.matchAll(ENTRY)].map(([, file, title, summary]) => ({
    file: file!,
    title: plain(title!),
    summary: plain(summary!),
  }));
}

/**
 * The entries whose page was added since the last release; `added` are repo-relative paths from git. Throws when an
 * added page is missing from the index, so a feature release never claims to have no features.
 */
export function releaseHighlights(entries: ChangeEntry[], added: string[]): ChangeEntry[] {
  const pages = added
    .filter(path => path.startsWith(CHANGES_DIR) && path.endsWith('.html') && path !== `${CHANGES_DIR}${CHANGES_INDEX}`)
    .map(path => path.slice(CHANGES_DIR.length));
  const missing = pages.filter(page => !entries.some(entry => entry.file === page));
  if (missing.length) throw new Error(`changes/index.html 缺少这些更新记录页的条目：${missing.join('、')}`);
  return entries.filter(entry => pages.includes(entry.file));
}

export function releaseNotes(highlights: ChangeEntry[], changesUrl: string): string {
  const lines = highlights.length
    ? highlights.map(entry => `${BULLET}${entry.title}${TITLE_SEPARATOR}${entry.summary}`)
    : [`${BULLET}${NO_HIGHLIGHTS}`];
  return `${[NOTES_HEADING, ...lines, `${CHANGES_LINK_LABEL}${changesUrl}`].join('\n')}\n`;
}
