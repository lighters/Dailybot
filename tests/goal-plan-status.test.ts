import { expect, test } from 'vitest';
import type { Goal } from '../src/contracts/goals';
import { goalPlanSummary, type GoalPlan } from '../web/src/GoalsPanel';

const now = Date.parse('2026-11-13T01:00:00Z');
const goal: Goal = {
  goalId: 'goal', botId: 'bot', title: '目标', status: 'active', revision: 1, doneWhen: '确认完成',
  deliverable: '一页纸', nextStep: '第一期', sourceTaskId: 'source', createdAt: new Date(now).toISOString(),
  updatedAt: new Date(now).toISOString(), routineIds: ['plan'],
};
const plan: GoalPlan = { id: 'plan', name: '计划', paused: false };

test('old minimal metadata and malformed dates remain readable without inventing a run', () => {
  expect(goalPlanSummary(goal, plan, now).text).toBe('尚无下一次计划时间');
  expect(goalPlanSummary(goal, { ...plan, nextRunAt: 'not-a-date' }, now).text).toBe('尚无下一次计划时间');
});
test('future and past persisted times have different labels without computing a new occurrence', () => {
  expect(goalPlanSummary(goal, { ...plan, nextRunAt: '2026-11-14T01:00:00Z' }, now).text).toContain('下次计划时间');
  const old = goalPlanSummary(goal, { ...plan, nextRunAt: '2020-01-01T01:00:00Z', until: '2020-01-01' }, now).text;
  expect(old).toContain('原定时间');
  expect(old).not.toMatch(/已结束|已完成|已过期/u);
});
test('unpaused errors are past records even when they say budget or previous run', () => {
  for (const lastError of ['等待每日模型预算恢复', '上一次运行还没结束', '上次提交失败']) {
    const summary = goalPlanSummary(goal, { ...plan, lastError }, now);
    expect(summary.text).toContain(`计划上次记录：${lastError}`);
    expect(summary.warning).toBe(true);
  }
});
test('pause attribution requires the current link, goal state and marker together', () => {
  const paused = { ...goal, status: 'paused' as const };
  const held = { ...plan, paused: true, pausedByGoal: goal.goalId };
  expect(goalPlanSummary(paused, held, now).text).toBe('随目标暂停');
  expect(goalPlanSummary(paused, { ...held, pausedByGoal: 'other' }, now).text).toBe('已暂停');
  expect(goalPlanSummary({ ...paused, routineIds: [] }, held, now).text).toBe('已暂停');
  expect(goalPlanSummary(goal, held, now).text).toBe('已暂停');
});
test('failed goal resume needs a matching marker as well as its historical held id', () => {
  const resumed = { ...goal, pausedRoutineIds: [plan.id] };
  expect(goalPlanSummary(resumed, { ...plan, paused: true }, now).text).toBe('已暂停');
  expect(goalPlanSummary(resumed, { ...plan, paused: true, pausedByGoal: goal.goalId }, now).text)
    .toContain('没能随目标恢复');
});
test('an unpaused plan under a paused goal describes only the recorded state', () => {
  const text = goalPlanSummary({ ...goal, status: 'paused' }, plan, now).text;
  expect(text).toContain('此计划未暂停');
  expect(text).not.toMatch(/恢复|取消|归属/u);
});
test('paused reasons describe persisted pause while active errors stay historical', () => {
  const summary = goalPlanSummary(goal, { ...plan, paused: true, lastError: '已到截止日期，计划已自动暂停' }, now);
  expect(summary.text).toContain('暂停原因：已到截止日期，计划已自动暂停');
  expect(summary.warning).toBe(true);
});
test('mail shows only trigger and recorded checks, never a computed future check', () => {
  const mail = { ...plan, trigger: { source: 'imap' as const, mailbox: 'INBOX' }, nextRunAt: '2099-01-01T01:00:00Z' };
  expect(goalPlanSummary(goal, mail, now).text).toContain('尚无检查记录');
  const summary = goalPlanSummary(goal, { ...mail, mailStatus: { checkedAt: '2026-11-13T00:00:00Z',
    lastPollError: '这次没能检查邮箱', resetAt: '2026-11-12T00:00:00Z' } }, now);
  expect(summary.text).toContain('上次检查');
  expect(summary.text).toContain('文件夹重建');
  expect(summary.text).not.toMatch(/下次|连接正常/u);
  expect(summary.warning).toBe(true);
});
