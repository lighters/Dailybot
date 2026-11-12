import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { LibraryPanel, type LibraryEntry } from '../web/src/LibraryPanel';

function render(entries?: LibraryEntry[], readState?: 'loading' | 'ready' | 'unavailable') {
  return renderToStaticMarkup(createElement(LibraryPanel, {
    botId: 'synthetic', entries, readState, active: true, onRefresh: async () => {},
  }));
}

test('unavailable unknown library is not loading or confirmed empty and keeps its existing add/import actions', () => {
  const html = render(undefined, 'unavailable');
  expect(html).toContain('暂时无法读取资料');
  expect(html).not.toContain('正在加载');
  expect(html).not.toContain('添加第一条笔记');
  expect(html).toContain('aria-label="添加资料笔记"');
  expect(html).toContain('导入文件');
});

test('legacy consumers without a read state keep their original pending rendering', () => {
  expect(render()).toContain('正在加载');
  expect(render()).not.toContain('暂时无法读取');
});

test('a confirmed successful empty library keeps its existing empty state', () => {
  const html = render([], 'ready');
  expect(html).toContain('添加第一条笔记');
  expect(html).not.toContain('正在加载');
  expect(html).not.toContain('暂时无法读取');
});

test('a failed read keeps a previously accepted library entry rather than replacing it with empty', () => {
  const note: LibraryEntry = { id: 'note', title: '上次真实资料', content: '合成正文', createdAt: '2026-11-13T00:00:00Z' };
  const html = render([note], 'unavailable');
  expect(html).toContain('上次真实资料');
  expect(html).not.toContain('添加第一条笔记');
});
