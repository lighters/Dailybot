import { expect, test } from 'vitest';
import { latestChangesPage, releaseNotes } from '../scripts/release/notes.js';

test('releaseNotes lists subjects and links the changes page', () => {
  const text = releaseNotes(['feat: a', 'fix: b'], 'changes/2026-10-19-x.html');
  expect(text).toContain('- feat: a\n- fix: b');
  expect(text).toContain('changes/2026-10-19-x.html');
});

test('releaseNotes omits the changes link when there is no page', () => {
  const text = releaseNotes(['feat: a'], null);
  expect(text).toContain('- feat: a');
  expect(text).not.toContain('changes/');
});

test('latestChangesPage picks the latest page dated today in Shanghai and never index.html', () => {
  const now = new Date('2026-10-19T16:30:00Z');
  const files = ['index.html', '2026-10-19-a.html', '2026-10-20-a.html', '2026-10-20-b.html', '2026-10-20-notes.txt'];
  expect(latestChangesPage(files, now)).toBe('changes/2026-10-20-b.html');
  expect(latestChangesPage(['index.html', '2026-10-18-a.html'], now)).toBeNull();
});
