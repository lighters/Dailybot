import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain';
import { APP_SOURCE_CHANGED } from '../src/contracts/app-source';
import type { AppReadProof, TaskStep } from '../src/contracts/events';
import { TaskSteps } from '../web/src/TaskSteps';

const repo = 'https://gitee.com/acme/widgets';
const task = {
  taskId: 'demo', status: 'succeeded' as const,
  appSource: { connectorId: 'gitee', revision: 2, resource: 'acme/widgets' },
  appSourceReceipt: { service: 'Gitee', title: 'acme/widgets' },
};
function step(id: string, proof?: AppReadProof, overrides?: Partial<TaskStep>): TaskStep {
  return {
    taskId: task.taskId, toolCallId: id, toolName: 'gitee_get_issue', label: '读取 Issue', status: 'succeeded',
    startedAt: '2026-12-12T09:00:00.000Z', finishedAt: '2026-12-12T09:00:01.200Z', appRead: proof, ...overrides,
  };
}
const read: AppReadProof = { status: 'read', target: 'Issue I987', url: repo + '/issues/I987' };
const render = (steps?: TaskStep[], extra?: Partial<TaskRecord>) =>
  renderToStaticMarkup(createElement(TaskSteps, { steps, task: { ...task, ...extra } }));

test('pre-tool revocation offers repair without inventing a read receipt', () => {
  const target = { ...task, status: 'failed' as const, error: APP_SOURCE_CHANGED };
  const html = renderToStaticMarkup(createElement(TaskSteps, { task: target, steps: [], onRepair() {} }));
  expect(html).toContain('检查连接与授权');
  expect(html).not.toMatch(/应用读取记录|读取失败|href=/u);
});

test('the host observation and original Issue are available without expanding raw steps', () => {
  const html = render([step('one', read)]);
  expect(html).toContain('已读取');
  expect(html).toContain('Issue I987');
  expect(html).toContain(`href="${read.url}"`);
  expect(html).toContain('打开 Issue');
  expect(html).toContain('noopener noreferrer');
  expect(html).not.toContain('<details open');
});

test('a timeline cannot claim a scoped read solely from a grant, task success or old steps', () => {
  expect(render()).toBe('');
  expect(render([], { status: 'running' })).toBe('');
  expect(render([])).toContain('未找到可核对的应用读取记录');
  expect(render([step('one')])).not.toContain('已读取');
  expect(render([step('one')])).not.toContain('href=');
  for (const html of [
    render([step('one', read, { taskId: 'other' })]),
    render([step('one', read, { status: 'running' })]),
    render([step('one', read, { status: 'failed' })]),
    render([step('one', read)], { appSource: undefined }),
    render([step('one', read)], { messageRecalledAt: new Date().toISOString() }),
  ]) expect(html).not.toMatch(/href=|已读取|Issue I987/u);
});

test('historical links require the original target and service even when the step says read', () => {
  for (const url of [read.url + '?extra=yes', repo + '/pulls/23', repo + '-fork', 'https://example.com/']) {
    expect(render([step('one', { ...read, url })])).not.toContain('href=');
  }
  expect(render([step('one', read)], { appSourceReceipt: { service: 'Lark', title: '团队' } })).not.toContain('href=');
  expect(render([step('one', { status: 'empty', url: repo, count: 0 })])).not.toContain('href=');
});

test('a partial list stays separate from empty and failed reads, and a model failure cannot erase prior reads', () => {
  const html = render([
    step('one', { status: 'read', count: 2, truncated: true, target: 'Issue 列表', url: repo }),
    step('two', { status: 'empty', target: '提交记录', count: 0 }),
    step('three', { status: 'failed', target: 'Issue 详情' }),
  ], { status: 'failed' });
  for (const label of ['仅部分内容', '2 条', '未查到', '读取失败', '打开仓库']) expect(html).toContain(label);
  expect(html.match(/href=/gu)).toHaveLength(1);
});

test('a WeCom workbook directory receipt does not describe a read of the cells', () => {
  const html = render([step('one', {
    status: 'read', count: 3, target: '工作表目录', url: 'https://doc.weixin.qq.com/sheet/W1',
  })], {
    appSource: { connectorId: 'wecom', revision: 1, resource: 'page:W1' },
    appSourceReceipt: { service: '企业微信', title: '表格 · 收支', wecomPage: 'sheet' },
  });
  expect(html).toContain('工作表目录');
  expect(html).toContain('打开表格');
  expect(html).not.toContain('单元格');
});

test.each([
  ['gitee', 'Gitee', 'acme/widgets'], ['wecom', '企业微信', 'page:doc'],
  ['feishu', '飞书', 'page:doc'], ['feishu', 'Lark', 'chat:oc_1'],
])('a verified %s read failure in %s offers one connection repair and no provider link', (connectorId, service, resource) => {
  const target = { ...task, appSource: { connectorId, revision: 1, resource }, appSourceReceipt: { service, title: '原资料' } };
  const failed = step('one', { status: 'failed', target: '读取', url: repo });
  const show = (steps: TaskStep[], extra: Partial<TaskRecord> = {}) => renderToStaticMarkup(createElement(TaskSteps, {
    task: { ...target, ...extra }, steps, onRepair() {},
  }));
  const html = show([failed, { ...failed, toolCallId: 'two' }]);
  expect(html).toContain('检查连接与授权');
  expect(html).not.toContain('href=');
  expect(html.match(/<button /gu)).toHaveLength(1);
  expect(show([failed], { messageRecalledAt: task.taskId })).not.toContain('检查连接');
  expect(show([{ ...failed, taskId: 'old' }])).not.toContain('检查连接');
  expect(show([step('one', { status: 'empty' })])).not.toContain('检查连接');
  expect(show([step('one', read)])).not.toContain('检查连接');
});

test('a live WeCom document link distinguishes the current copy from the version read for the task', () => {
  const html = render([step('one', {
    status: 'read', target: '文档', url: 'https://doc.weixin.qq.com/doc/W1',
  })], {
    appSource: { connectorId: 'wecom', revision: 1, resource: 'page:W1' },
    appSourceReceipt: { service: '企业微信', title: '例会', wecomPage: 'doc' },
  });
  expect(html).toContain('打开文档（当前版）');
});
