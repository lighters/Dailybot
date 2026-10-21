import { expect, test } from 'vitest';
import { changeEntries, releaseHighlights, releaseNotes } from '../scripts/release/notes.js';

const INDEX = `<ol>
    <li>
      <time datetime="2026-10-21">2026-10-21</time>
      <a href="2026-10-21-message-actions.html">消息上的表情回应、回复和更多</a>
      <p>悬停一条消息贴一个表情，引用它来回复。</p>
    </li>
    <li>
      <time datetime="2026-10-21">2026-10-21</time>
      <a href="2026-10-21-presence.html">助手在工作时，头像告诉你</a>
      <p>工作中的头像外有一圈会呼吸的环。</p>
    </li>
    <li>
      <time datetime="2026-10-20">2026-10-20</time>
      <a href="2026-10-20-connectors.html">连接 GitHub 和 Gitee</a>
      <p>助手可以读仓库的 issue。</p>
    </li>
  </ol>`;

test('changeEntries reads each entry of changes/index.html in order', () => {
  expect(changeEntries(INDEX)).toEqual([
    { file: '2026-10-21-message-actions.html', title: '消息上的表情回应、回复和更多', summary: '悬停一条消息贴一个表情，引用它来回复。' },
    { file: '2026-10-21-presence.html', title: '助手在工作时，头像告诉你', summary: '工作中的头像外有一圈会呼吸的环。' },
    { file: '2026-10-20-connectors.html', title: '连接 GitHub 和 Gitee', summary: '助手可以读仓库的 issue。' },
  ]);
});

test('releaseHighlights keeps only the pages added since the last release, in index order', () => {
  const added = ['changes/2026-10-21-presence.html', 'changes/2026-10-21-message-actions.html', 'changes/index.html'];
  expect(releaseHighlights(changeEntries(INDEX), added).map(entry => entry.title)).toEqual([
    '消息上的表情回应、回复和更多',
    '助手在工作时，头像告诉你',
  ]);
});

test('entry text with markup or entities becomes plain words', () => {
  const html = '<a href="2026-10-19-x.html">桌面 &amp; 发布</a>\n      <p>运行 <code>pnpm release</code> 发布。</p>';
  expect(changeEntries(html)).toEqual([{ file: '2026-10-19-x.html', title: '桌面 & 发布', summary: '运行 pnpm release 发布。' }]);
});

test('an added page missing from the index stops the release instead of being dropped', () => {
  expect(() => releaseHighlights(changeEntries(INDEX), ['changes/2026-10-22-new.html'])).toThrow('2026-10-22-new.html');
});

test('releaseNotes is plain text a native dialog can show: no markdown, no commit subjects', () => {
  const text = releaseNotes(releaseHighlights(changeEntries(INDEX), ['changes/2026-10-21-presence.html']), 'https://x/changes/index.html');
  expect(text).toBe('本次更新\n· 助手在工作时，头像告诉你：工作中的头像外有一圈会呼吸的环。\n完整更新记录：https://x/changes/index.html\n');
  expect(text).not.toMatch(/##|\]\(|feat|docs:/u);
});

test('releaseNotes says so when no change page was added', () => {
  expect(releaseNotes([], 'https://x/changes/index.html')).toContain('这一版没有新的功能，只有修复和整理。');
});
