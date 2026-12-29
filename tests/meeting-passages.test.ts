import { expect, it } from 'vitest';
import { searchLibrary } from '../src/bots/library-search.js';

const subjects = [
  ['验收 负责人', '验收负责人为小林。', '验收负责人为小禾。'],
  ['续约 截止日', '续约截止日为周三。', '续约截止日为周四。'],
  ['灰度 交付人', '灰度交付人为小林。', '灰度交付人为小禾。'],
];

const doc = (noteId: string, content: string) => ({ noteId, title: '项目例会', revision: 1, content });
const gap = '其他议题。'.repeat(120);

for (const [query, oldText, newText] of subjects) {
  const keyword = query.split(' ')[0];
  const old = '上周旧案：' + oldText;
  const current = '本周决定：' + newText;
  it.each([
    ['短文', current, '无关内容'],
    ['单词高频', current, keyword.repeat(16)],
    ['文末决定', keyword + '预告。' + gap + current, '无关内容'],
    ['旧案在前', old + gap + current, '无关内容'],
    ['新案在前', current + gap + old, '无关内容'],
    ['高频同名旧稿', current, old.repeat(7)],
  ])(query + ' · %s ranks the indicated decision and retains competing evidence', (_label, content, other) => {
    const docs = [doc('b', other), doc('a', content)];
    const [hit] = searchLibrary(docs, query);
    expect(hit.noteId).toBe('a');
    expect(hit.snippet).toContain(newText);
    expect(hit.snippet.length).toBeLessThanOrEqual(300);
    expect(content.slice(hit.offset, hit.offset + hit.snippet.length)).toBe(hit.snippet);
    if ((content + other).includes(old)) {
      const alternative = hit.alsoCheck!;
      expect(alternative.snippet).toContain(oldText);
      const source = docs.find(d => d.noteId === alternative.noteId)!;
      expect(source.content.slice(alternative.offset, alternative.offset + alternative.snippet.length)).toBe(alternative.snippet);
    }
  });
}

it('surfaces competing unlabelled decisions without inventing a current revision from frequency or position', () => {
  const first = '验收负责人是小林。';
  const second = '验收负责人是小禾。';
  const content = first.repeat(7) + gap + second;
  const [hit] = searchLibrary([doc('a', content)], '验收 负责人');
  const both = hit.snippet + hit.alsoCheck?.snippet;
  expect(both).toContain(first);
  expect(both).toContain(second);
});

it('does not call different matched terms candidates for the same decision', () => {
  const docs = [doc('one', '清单信息'), doc('two', '验收流程')];
  const hits = searchLibrary(docs, '清单 验收');
  expect(hits).toHaveLength(2);
  expect(hits.every(item => !item.alsoCheck)).toBe(true);
  const single = searchLibrary([doc('one', '清单信息' + gap + '验收流程')], '清单 验收');
  expect(single[0].alsoCheck).toBeUndefined();
});

it('keeps both decisions when their snippets overlap but the cited keywords do not', () => {
  const old = '上周旧案：验收负责人是小林。';
  const current = '本周决定：验收负责人是小禾。';
  const content = old + '其他议题。'.repeat(60) + current;
  const [hit] = searchLibrary([doc('a', content)], '验收 负责人');
  expect(hit.snippet).toContain(current);
  expect(hit.alsoCheck?.snippet).toContain(old);
});
