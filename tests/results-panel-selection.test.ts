import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { DeliverableListing } from '../src/contracts/deliverable';
import { ResultsPanel } from '../web/src/ResultsPanel';

const row = (id: string, excluded?: boolean): DeliverableListing => ({
  id, taskId: id, botId: 'main', title: id, rootId: id, version: 1,
  botName: 'Daily', createdAt: '2026-10-23T02:00:00Z', ...(excluded === undefined ? {} : { excluded }),
});
function render(deliverables: DeliverableListing[], query = '') {
  return renderToStaticMarkup(createElement(ResultsPanel, {
    deliverables, query, onQuery() {}, onOpen() {},
    filters: { botId: '', from: '', to: '' }, onFilter() {},
  }));
}

test('only explicitly saved replies count as saved; candidates stay discoverable and exclusions stay hidden', () => {
  const html = render([row('自动候选'), row('用户保存', false), row('已取消', true)]);
  expect(html).toContain('<h3>已保存 <span>1</span></h3>');
  expect(html.indexOf('用户保存')).toBeLessThan(html.indexOf('自动候选'));
  expect(html).toMatch(/<details[^>]*class="results-candidates"[^>]*>/u);
  expect(html).not.toMatch(/<details[^>]*class="results-candidates"[^>]*open/u);
  expect(html).not.toContain('已取消');
});

test('an all-candidate workspace shows zero saved and a distinct saved empty state', () => {
  const html = render([row('候选一'), row('候选二')]);
  expect(html).toContain('<h3>已保存 <span>0</span></h3>');
  expect(html).toContain('还没有已保存的成果');
  expect(html).toContain('候选');
  expect(html).toContain('候选一');
});

test('search applies to both saved and candidate counts without opening the advanced filters', () => {
  const html = render([row('晨报', false), row('晨报候选'), row('周报', false)], '晨报');
  expect(html).toContain('<h3>已保存 <span>1</span></h3>');
  expect(html).not.toContain('周报');
  expect(html).toMatch(/<details[^>]*class="results-filter-disclosure"[^>]*>/u);
  expect(html).not.toMatch(/<details[^>]*class="results-filter-disclosure"[^>]*open/u);
});
