import { shanghaiDate } from './version.js';

const NOTES_HEADING = '## 本次更新';
const CHANGES_LINK_LABEL = '完整更新记录';
const CHANGES_INDEX = 'index.html';

export function releaseNotes(subjects: string[], changesPage: string | null): string {
  const lines = [NOTES_HEADING, '', ...subjects.map((subject) => `- ${subject}`)];
  if (changesPage !== null) lines.push('', `${CHANGES_LINK_LABEL}：[${changesPage}](${changesPage})`);
  return `${lines.join('\n')}\n`;
}

/** `files` are entries of `changes/`; returns the repo-relative path of today's (Shanghai) latest page. */
export function latestChangesPage(files: string[], now: Date): string | null {
  const today = shanghaiDate(now);
  const pages = files.filter((file) => file !== CHANGES_INDEX && file.startsWith(`${today}-`) && file.endsWith('.html'));
  const latest = pages.sort().at(-1);
  return latest === undefined ? null : `changes/${latest}`;
}
