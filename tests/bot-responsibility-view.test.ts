import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { ResponsibilitySummary } from '../web/src/ResponsibilitySummary';
import type { BotResponsibility } from '../src/contracts/bot-responsibility';

const empty: BotResponsibility = { goals: [], goalsOmitted: 0, pendingCount: 0, unseenCount: 0 };
const render = (summary: BotResponsibility | undefined = empty, extra: object = {}) =>
  renderToStaticMarkup(createElement(ResponsibilitySummary, {
    summary, routines: [], connected: true, active: true, unavailable: false, ...extra,
  }));

test('a scheduled Issue observation is not promised as a model run', () => {
  const plan = { name: '导出', paused: false, nextRunAt: '2020-01-01T00:00:00Z', issueWatch: { number: 'I123' } };
  const html = render(empty, { routines: [plan] });
  expect(html).toContain('下次核对');
  expect(html).toContain('#I123');
  expect(html).toContain('等待核对');
  expect(html).not.toContain('等待运行');
});

test('responsibility has honest empty/loading/unavailable states and adds no navigation or edit controls', () => {
  const html = render();
  for (const text of ['责任摘要', '还没有持续目标或计划', '尚未安排下次运行', '还没有运行记录', '现在没有等你处理的卡片']) {
    expect(html).toContain(text);
  }
  expect(html).not.toMatch(/<button|<a |<input|role="tab|<aside|<nav/);
  expect(render(empty, { summary: undefined })).toContain('正在读取责任摘要');
  expect(render(empty, { unavailable: true })).toContain('暂时无法读取宿主状态');
  expect(render(empty, { connected: false })).toContain('运行环境未连接');
  expect(render({ ...empty, pendingCount: 1, nextPending: { label: '提问', summary: '整理哪一周？', group: true } }))
    .toContain('提问：整理哪一周？');
});

test('paused goals and plans never promise execution; only the earliest enabled timed plan supplies the next time', () => {
  const summary = { ...empty, goals: [{ goalId: 'g', title: '核对行业变化', status: 'paused' as const }] };
  const paused = { name: '旧计划', paused: true, nextRunAt: '2090-01-01T01:00:00Z' };
  expect(render(summary, { routines: [paused] })).toContain('已暂停');
  expect(render(summary, { routines: [paused] })).toContain('尚未安排下次运行');
  const html = render(summary, { routines: [paused, { name: '周报', paused: false, nextRunAt: '2090-01-02T01:00:00Z' }] });
  expect(html).toContain('周报');
  expect(html).toContain('上海时间');
  expect(render(summary, { routines: [{ name: '邮件', paused: false, trigger: {} }] })).toContain('等待新邮件');
  expect(render(summary, { active: false })).toContain('助手已归档');
});

test.each(['failed', 'cancelled', 'queued', 'running', 'succeeded'] as const)(
  'latest %s keeps its real status and simulated boundary', status => {
  const summary: BotResponsibility = {
    ...empty, pendingCount: 1, unseenCount: 2,
    latestTask: {
      taskId: 't', prompt: '核对来源', status, phase: '', createdAt: '2026-10-28T01:00:00Z',
      simulation: true, waiting: false,
    },
    latestSaved: { id: 'd', taskId: 'older', title: '旧成果', version: 2, createdAt: '2026-10-27T01:00:00Z', simulation: true },
  };
  const html = render(summary);
  expect(html).toContain({ failed: '回复失败', cancelled: '已取消', queued: '等待执行', running: '进行中', succeeded: '已回复' }[status]);
  expect(html).toContain('模拟结果');
  expect(html).toContain('最近保存：旧成果');
  expect(html).toContain('1 件待处理');
  expect(html).toContain('2 条未查看的计划结果');
  const waitingHtml = render({ ...summary, latestTask: { ...summary.latestTask!, waiting: true } });
  const recent = waitingHtml.slice(waitingHtml.indexOf('最近进展'), waitingHtml.indexOf('<span class="panel-row-title">需要你处理'));
  expect(recent).toContain({ failed: '回复失败', cancelled: '已取消', queued: '等待执行', running: '进行中', succeeded: '已回复' }[status]);
  expect(recent).toContain(' · 需要你处理');
  expect(recent.indexOf('task-outcome')).toBeLessThan(recent.indexOf('需要你处理'));
  expect(render(summary, { unavailable: true })).not.toContain('旧成果');
  expect(render(summary, { connected: false })).not.toContain('已回复');
});

test.each(['failed', 'retrying', 'succeeded'] as const)(
  'same-round pending card preserves the saved operation and %s reply outcome', replyStatus => {
    const summary: BotResponsibility = {
      ...empty, pendingCount: 1, nextPending: { label: '记忆', summary: '核对公开来源', group: false },
      latestTask: {
        taskId: 'saved-operation', prompt: '创建计划并记住来源要求', status: 'failed', phase: '',
        createdAt: '2026-10-28T01:00:00Z', simulation: false, waiting: true,
        routineResult: { action: 'create', routineId: 'plan', summary: '已创建计划' }, replyStatus,
      },
    };
    const html = render(summary);
    const recent = html.slice(html.indexOf('最近进展'), html.indexOf('<span class="panel-row-title">需要你处理'));
    const replyLabel = { failed: '聊天回复失败', retrying: '聊天回复生成中', succeeded: '已回复' }[replyStatus];
    expect(recent).toContain('计划操作已保存');
    expect(recent).toContain(replyLabel);
    expect(recent).toContain(' · 需要你处理');
    expect(recent.indexOf(replyLabel)).toBeLessThan(recent.indexOf('需要你处理'));
  },
);
