import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { Deliverable } from '../src/contracts/deliverable';
import { PageCard } from '../web/src/PageCard';
import { PageStage } from '../web/src/PageStage';
import { GroupReplyContent, PageCompanion } from '../web/src/GroupConversation';

const page: Deliverable = {
  id: 'dlv:parity', rootId: 'dlv:parity', taskId: 'parity', botId: 'author', title: '四项目汇报',
  version: 2, createdAt: '2026-11-03T09:00:00Z',
  page: { content: '# 四项目汇报\n\n## 执行总览\n\n真实摘要\n\n## 风险\n\n待核\n\n```md\n## 非目录\n```', simulated: true },
};
const noop = () => {};

test('group Page retains its independent delivery explanation before the document card', () => {
  const html = renderToStaticMarkup(createElement(GroupReplyContent, {
    content: '整理好了，日期仍需确认。', taskId: page.taskId, pages: [page], savable: true, busy: false,
    onOpen: noop, onSave: noop,
  }));
  expect(html).toContain('整理好了，日期仍需确认。');
  expect(html.indexOf('整理好了')).toBeLessThan(html.indexOf('class="page-card"'));
  expect(html).not.toContain('保存为成果');
});

test('document card previews the actual Page and exposes its saved version', () => {
  const html = renderToStaticMarkup(createElement(PageCard, { page, preview: page.page!.content, onOpen: noop }));
  expect(html).toContain('真实摘要');
  expect(html).toContain('第 2 版');
  expect(html).toContain('执行总览');
  expect(html.match(/<button /gu)).toHaveLength(1);
  expect(html).not.toContain('href="#');
});

test('reading exposes unique keyboard-reachable section anchors, excluding fenced headings', () => {
  const html = renderToStaticMarkup(createElement(PageStage, {
    detail: { deliverable: page, content: page.page!.content, simulated: true, versions: [page] },
    onClose: noop, onExport: async () => {},
  }));
  expect(html).toContain('本文内容');
  expect(html.indexOf('aria-label="文档目录"')).toBeLessThan(html.indexOf('<article'));
  expect(html.match(/href="#/gu)).toHaveLength(2);
  const targets = [...html.matchAll(/href="#([^"]+)"/gu)].map(match => match[1]);
  expect(new Set(targets).size).toBe(2);
  for (const id of targets) expect(html).toContain(`id="${id}"`);
  expect(html).toContain('模拟成果，不是真实模型生成');
});

test('outline anchors remain unique for duplicate titles and exclude long tilde-fenced examples', () => {
  const content = '# 标题\n\n## 重复\n\n~~~~md\n## 不应导航\n~~~\n## 仍在代码内\n~~~~\n\n## 重复';
  const html = renderToStaticMarkup(createElement(PageStage, {
    detail: { deliverable: page, content, simulated: false, versions: [page] }, onClose: noop, onExport: async () => {},
  }));
  const targets = [...html.matchAll(/href="#([^"]+)"/gu)].map(match => match[1]);
  expect(targets).toHaveLength(2);
  expect(new Set(targets).size).toBe(2);
  expect(html).toContain('不应导航');
  expect(html).toContain('仍在代码内');
});

test('opening a Page explains the bound document before the first companion turn', () => {
  const html = renderToStaticMarkup(createElement(PageCompanion, {
    page, author: '会议助手', groupAuthor: true,
  }));
  expect(html).toContain('四项目汇报');
  expect(html).toContain('可以继续提问或修改');
  expect(html).toContain('@会议助手');
  expect(html).not.toMatch(/<textarea|<input|<button/);
});
