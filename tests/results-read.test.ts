import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { ResultsPanel } from '../web/src/ResultsPanel';
import type { DeliverableListing } from '../src/contracts/deliverable';

const saved: DeliverableListing = {
  id: 'saved', taskId: 'saved', botId: 'a', title: '已保存快照', rootId: 'saved', version: 1,
  botName: '甲助手', createdAt: '2026-11-13T02:00:00Z', excluded: false,
};
const render = (status: 'loading' | 'ready' | 'unavailable', hasSnapshot: boolean, deliverables: DeliverableListing[] = []) =>
  renderToStaticMarkup(createElement(ResultsPanel, {
    deliverables, query: '', onQuery() {}, onOpen() {}, onRefresh() {},
    readState: { status, hasSnapshot, ...(status === 'unavailable' ? { error: '合成读取失败' } : {}) },
  }));

test.each(['loading', 'unavailable'] as const)('%s without a successful snapshot reports unknown rather than empty', status => {
  const html = render(status, false);
  expect(html).toContain('<h3>已保存 <span>—</span></h3>');
  expect(html).not.toContain('results-empty');
  expect(html).not.toContain('没有匹配');
  expect(html).not.toContain('还没有已保存');
  expect(html).toContain(status === 'loading' ? '正在读取成果' : '合成读取失败');
  expect(html.match(/>刷新成果<\/button>/gu)).toHaveLength(1);
});

test('only a successful empty snapshot confirms zero saved results', () => {
  const html = render('ready', true);
  expect(html).toContain('<h3>已保存 <span>0</span></h3>');
  expect(html).toContain('还没有已保存的成果');
  expect(html).not.toContain('role="alert"');
});

test.each(['loading', 'unavailable'] as const)('%s labels the last complete snapshot as possibly stale', status => {
  const html = render(status, true, [saved]);
  expect(html).toContain('已保存快照');
  expect(html).toContain('<h3>已保存 <span>1</span></h3>');
  expect(html).toContain('上次结果');
  expect(html).toContain('可能未更新');
});
