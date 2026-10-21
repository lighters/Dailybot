// Release notes are plain text: the update window shows them as a list, and clients older than that window show
// the same body in a native dialog that cannot render markdown.
const NOTES_HEADING = '本次更新';
const BULLET = '· ';
const TITLE_SEPARATOR = '：';
const CHANGES_LINK_LABEL = '完整更新记录：';
const NO_HIGHLIGHTS = '这一版没有新的功能，只有修复和整理。';
const CHANGES_DIR = 'changes/';

export interface ChangeEntry {
  file: string;
  title: string;
  summary: string;
}

const ENTRY = /<a href="([^"]+\.html)">([^<]+)<\/a>\s*<p>([^<]+)<\/p>/gu;

/** The entries of changes/index.html, newest first as the page lists them. */
export function changeEntries(indexHtml: string): ChangeEntry[] {
  return [...indexHtml.matchAll(ENTRY)].map(([, file, title, summary]) => ({
    file: file!,
    title: title!.trim(),
    summary: summary!.trim(),
  }));
}

/** The entries whose page was added since the last release; `added` are repo-relative paths from git. */
export function releaseHighlights(entries: ChangeEntry[], added: string[]): ChangeEntry[] {
  const pages = new Set(added.filter(path => path.startsWith(CHANGES_DIR)).map(path => path.slice(CHANGES_DIR.length)));
  return entries.filter(entry => pages.has(entry.file));
}

export function releaseNotes(highlights: ChangeEntry[], changesUrl: string): string {
  const lines = highlights.length
    ? highlights.map(entry => `${BULLET}${entry.title}${TITLE_SEPARATOR}${entry.summary}`)
    : [`${BULLET}${NO_HIGHLIGHTS}`];
  return `${[NOTES_HEADING, ...lines, `${CHANGES_LINK_LABEL}${changesUrl}`].join('\n')}\n`;
}
