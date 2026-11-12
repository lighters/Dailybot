import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { InboxPanel } from '../web/src/InboxPanel.js';
import type { InboxItem } from '../src/contracts/inbox.js';

const item: InboxItem = {
  taskId: 'original-task', botId: 'bot', routineName: '合成计划', status: 'succeeded', preview: '合成报告',
  unread: true, materials: 0, createdAt: '2026-11-13T00:00:00Z',
};
function view(status: 'loading' | 'ready' | 'unavailable', hasSnapshot: boolean, items: InboxItem[] = []) {
  const props = { items, upcoming: [], bots: [{ botId: 'bot', name: '合成作者' }], onOpen: () => undefined,
    readState: { status, hasSnapshot, error: status === 'unavailable' ? '合成503' : undefined } };
  return renderToStaticMarkup(createElement(InboxPanel, props));
}
test('first loading is unknown rather than a confirmed zero or never-run statement', () => {
  const html = view('loading', false);
  expect(html).toContain('—');
  expect(html).toContain('正在读取计划结果');
  expect(html).not.toContain('还没有计划运行过');
});
test('first failure shows a local read error without inventing an empty history', () => {
  const html = view('unavailable', false);
  expect(html).toContain('role="alert"');
  expect(html).toContain('合成503');
  expect(html).toContain('—');
  expect(html).not.toContain('还没有计划运行过');
});
test('an accepted empty snapshot alone confirms no plan has run', () => {
  expect(view('ready', true)).toContain('还没有计划运行过');
  expect(view('ready', true)).not.toContain('—');
});
for (const state of ['loading', 'unavailable'] as const) {
  test(`${state} preserves the complete old snapshot and labels its age`, () => {
    const html = view(state, true, [item]);
    expect(html).toContain('合成报告');
    expect(html).toContain('上次');
    expect(html).not.toContain('还没有计划运行过');
  });
}
