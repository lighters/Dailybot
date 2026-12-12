import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Deliverable } from '../src/contracts/deliverable';
import type { TaskRecord } from '../src/contracts/domain';
import { ResultHistory } from '../web/src/ResultHistory';
import { ResultsPanel } from '../web/src/ResultsPanel';

const result: Deliverable = {
  id: 'dlv:t2', taskId: 't2', botId: 'main', title: '研究结果', version: 2,
  rootId: 'dlv:t1', previousId: 'dlv:t1', createdAt: '2026-11-03T08:00:00Z', excluded: false,
};
const previous: Deliverable = { ...result, id: 'dlv:t1', taskId: 't1', version: 1, previousId: undefined };
const task: TaskRecord = {
  taskId: 't2', runId: 'r2', botId: 'main', revision: 1, prompt: '整理研究', history: [], status: 'succeeded',
  phase: 'done', maxRequests: 3, delayMs: 0, createdAt: result.createdAt, updatedAt: result.createdAt,
  botSnapshot: {
    botId: 'main', ownerId: 'o', name: 'Daily', purpose: '研究', profileVersion: 1, status: 'active',
    pinned: false, hidden: false, isMain: true, color: '#168a83', createdAt: result.createdAt, updatedAt: result.createdAt,
  },
};
const noop = () => {};
const render = (extra: Partial<Parameters<typeof ResultHistory>[0]> = {}) => renderToStaticMarkup(createElement(ResultHistory, {
  result, onBack: noop, onOpen: noop, onChanged: noop, onSchedule: noop,
  initialDetail: {
    deliverable: result, versions: [previous, result], response: '不应渲染的全文\n新的文字', task,
    comparison: { id: previous.id, response: '不应渲染的全文\n旧的文字' },
  },
  ...extra,
}));

describe('result history in the existing results panel', () => {
  it('has one subpage name and back action, and opens the selected version without a second reader', () => {
    const html = render();
    expect(html.match(/<h3[^>]*>历史与管理<\/h3>/gu)).toHaveLength(1);
    expect(html).toContain('返回成果');
    expect(html).toContain('打开第 2 版');
    expect(html).toContain('选择版本');
    expect(html).not.toContain('不应渲染的全文');
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('当前版全文');
  });

  it('reports frozen Page simulation without marking its complete body as a truncated reply', () => {
    const published = { ...result, page: { content: '保存的文档', simulated: true } };
    const html = render({ initialDetail: {
      deliverable: published, versions: [published], response: published.page.content,
      task: { ...task, responseTruncated: true },
    } });
    expect(html).toContain('模拟成果，不是真实模型生成');
    expect(html).not.toContain('截断');
  });

  it('labels an older saved reply without model evidence as unknown', () => {
    expect(render()).toContain('生成方式未记录');
  });

  it('retains textual differences, save management, copy and original-task actions', () => {
    const html = render();
    expect(html).toContain('版本文字变化');
    expect(html).toContain('旧的文字');
    expect(html).toContain('不代表结论已核验');
    expect(html).toContain('复制全文');
    expect(html).toContain('取消保存');
    expect(html).toContain('存入资料');
    expect(html).toContain('按此方式定时做');
    expect(html).toContain('来源：Daily');
  });

  it('keeps group results out of personal library and schedule actions', () => {
    const grouped = { ...result, groupId: 'group' };
    const html = render({
      result: grouped,
      initialDetail: { deliverable: grouped, versions: [grouped], response: '群回复', task: { ...task, groupId: 'group' } },
    });
    expect(html).toContain('群聊');
    expect(html).not.toContain('>存入资料<');
    expect(html).not.toContain('按此方式定时做');
  });

  it.each([
    { ...task, botId: 'other' },
    { ...task, taskId: previous.taskId },
    { ...task, messageRecalledAt: result.createdAt },
    { ...task, parentTaskId: 'parent' },
    undefined,
  ])('requires an available matching private task before offering reuse (%#)', source => {
    const html = render({ initialDetail: { deliverable: result, versions: [result], response: '结果', task: source } });
    expect(html).not.toContain('按此方式定时做');
    expect(html).not.toContain('存入资料');
    if (source?.messageRecalledAt) expect(html).toContain('已撤回');
    if (source?.parentTaskId) expect(html).toContain('交办成果');
  });

  it('labels candidates, simulation and incomplete responses explicitly', () => {
    const candidate = { ...result, excluded: undefined, truncated: true as const };
    const html = render({
      result: candidate,
      initialDetail: {
        deliverable: candidate, versions: [candidate], response: '未完',
        task: { ...task, model: { mode: 'simulation', providerId: 'faux', modelId: 'faux-1' } },
      },
    });
    expect(html).toContain('候选');
    expect(html).toContain('保存为成果');
    expect(html).toContain('模拟');
    expect(html).toContain('截断');
  });

  it('shows real loading state before API detail is available', () => {
    const html = render({ initialDetail: undefined });
    expect(html).toContain('正在读取成果');
    expect(html).not.toContain('复制全文');
  });

  it('uses the existing management callback for candidates and saved results, with truthful empty guidance', () => {
    const listing = renderToStaticMarkup(createElement(ResultsPanel, {
      deliverables: [{ ...result, botName: 'Daily' }, { ...previous, excluded: undefined, botName: 'Daily' }],
      query: '', onQuery: noop, onOpen: noop, onReview: noop,
    }));
    expect(listing.match(/>历史与管理<\/button>/gu)).toHaveLength(2);
    expect(listing).not.toContain('预览与版本');
    const empty = renderToStaticMarkup(createElement(ResultsPanel, {
      deliverables: [], query: '', onQuery: noop, onOpen: noop,
    }));
    expect(empty).toContain('普通回复');
    expect(empty).toContain('候选');
  });
});
