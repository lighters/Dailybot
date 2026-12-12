import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BotDefinition } from '../src/contracts/domain';
import { TaskOutcome, RoutineExecution, routineRunLabel, friendlyTaskError, taskOutcome, type PresentedTask } from '../web/src/task-outcome';
import { TaskPanel } from '../web/src/TaskPanel';
const bot: BotDefinition = { botId: 'bot', ownerId: 'owner', name: '助手', purpose: '工作伙伴', profileVersion: 1, status: 'active', pinned: false, hidden: false, isMain: true, color: '#168a83', createdAt: '2026-10-13T00:00:00Z', updatedAt: '2026-10-13T00:00:00Z' };
const task = (patch: Partial<PresentedTask> = {}): PresentedTask => ({ taskId: 'task', runId: 'run', botId: 'bot', revision: 1, prompt: '每天九点准备简报', botSnapshot: bot, history: [], status: 'failed', phase: 'model_error: ECONNRESET', error: 'model_error: ECONNRESET', maxRequests: 12, delayMs: 0, createdAt: bot.createdAt, updatedAt: bot.updatedAt, routineResult: { action: 'create', routineId: 'routine', summary: '每日简报已创建' }, ...patch });
describe('independent plan operation and chat reply presentation', () => {
 it('keeps a legacy saved operation successful while exposing reply failure and retry', () => {
  const value = task(); const outcome = taskOutcome(value);
  expect(outcome.operationSaved).toBe(true); expect(outcome.canRetry).toBe(true);
  const html = renderToStaticMarkup(createElement(TaskPanel, { tasks: [value], onCancel() {}, onRetry() {} }));
  expect(html).toContain('计划操作已保存'); expect(html).toContain('聊天回复失败'); expect(html).toContain('重试聊天回复'); expect(html).not.toContain('model_error'); expect(html).not.toContain('执行失败');
 });
 it('uses completed reply override even if original execution status remains failed', () => {
  const value = task({ replyStatus: 'succeeded' });
  expect(taskOutcome(value).canRetry).toBe(false); expect(friendlyTaskError(value)).toBeUndefined();
  const html = renderToStaticMarkup(createElement(TaskOutcome, { task: value }));
  expect(html).toContain('计划操作已保存'); expect(html).toContain('已回复'); expect(html).not.toContain('聊天回复失败');
 });
 it('does not expose a second operation receipt or retry while a reply retry is active', () => {
  expect(taskOutcome(task({ replyStatus: 'retrying', replyRetryTaskId: 'retry' })).canRetry).toBe(false);
  const html = renderToStaticMarkup(createElement(TaskOutcome, { task: task({ replyRetryOf: 'original', status: 'running' }) }));
  expect(html).toContain('聊天回复重试中'); expect(html).not.toContain('计划操作已保存');
 });
 it('renders the same independent states in the work drawer task list', () => {
  const html = renderToStaticMarkup(createElement(TaskPanel, { tasks: [task()], onRetry() {}, onCancel() {} }));
  expect(html).toContain('计划操作已保存'); expect(html).toContain('聊天回复失败'); expect(html).toContain('重试聊天回复'); expect(html).not.toContain('model_error');
 });
 it('hides internal retry prompts in both task surfaces', () => {
  const value = task({ replyRetryOf: 'original', status: 'running', prompt: 'INTERNAL_RECEIPT_JSON:{"routineId":"private"}' });
  const panel = renderToStaticMarkup(createElement(TaskPanel, { tasks: [value], onCancel() {} }));
  expect(panel).toContain('补充已保存计划的确认回复'); expect(panel).not.toContain('INTERNAL_RECEIPT_JSON'); expect(panel).not.toContain('private');
 });
 it('presents persisted scheduled occurrence and execution status instead of a user request', () => {
  const value = task({ origin: 'routine', routineResult: undefined, status: 'succeeded', response: '已保存简报', routineExecution: { routineId: 'routine', routineName: '晨间简报', scheduledAt: '2026-10-14T01:00:00Z', revision: 2 } });
  const html = renderToStaticMarkup(createElement(TaskPanel, { tasks: [value], onCancel() {} }));
  expect(html).toContain('定时任务 · 晨间简报'); expect(html).toContain('计划执行'); expect(html).toContain('上海时间'); expect(html).toContain('执行完成 · 结果已保存');
  expect(routineRunLabel({ paused: true, schedule: { kind: 'once' }, lastTaskId: value.taskId }, value)).toBe('已完成');
 });
 it('keeps scheduled work visibly stopping until the cancellation settles', () => {
  const pending = task({ origin: 'routine', routineResult: undefined, status: 'cancelled', phase: '正在停止执行', cancellationPending: true });
  const once = { paused: true, schedule: { kind: 'once' }, lastTaskId: pending.taskId };
  expect(routineRunLabel(once, pending)).toBe('正在停止');
  expect(taskOutcome(pending).replyLabel).toBe('正在停止');
  expect(friendlyTaskError(pending)).toBeUndefined();
  const settled = { ...pending, cancellationPending: false };
  expect(routineRunLabel(once, settled)).toBe('本次已取消');
  expect(taskOutcome(settled).replyLabel).toBe('已取消');
 });
 it('distinguishes queued, running, pending recovery and persisted recovery without inferring it', () => {
  const base = { origin: 'routine' as const, routineResult: undefined };
  expect(taskOutcome(task({ ...base, status: 'queued' })).replyLabel).toBe('等待执行');
  expect(taskOutcome(task({ ...base, status: 'running', phase: 'Pi Durable 执行中' })).replyLabel).toBe('执行中');
  expect(taskOutcome(task({ ...base, status: 'running', phase: '等待恢复重试' })).replyLabel).toBe('等待恢复执行');
  const recovered = renderToStaticMarkup(createElement(RoutineExecution, { task: task({ ...base, status: 'running', recoveredAt: '2026-10-14T01:01:00Z' }) }));
  expect(recovered).toContain('重启后已恢复');
  const untouched = renderToStaticMarkup(createElement(RoutineExecution, { task: task({ ...base, status: 'running', revision: 20 }) }));
  expect(untouched).not.toContain('重启后已恢复');
  expect(taskOutcome(task({ ...base, status: 'running', phase: 'Pi Durable 执行中', recoveredAt: '2026-10-14T01:01:00Z' })).replyLabel).toBe('恢复执行中');
  expect(routineRunLabel({ paused: true, lastError: '每日真实请求预算已用完' })).toBe('等待可用预算');
  // The scheduler keeps a due plan running and only notes the wait; the note clears once the plan runs.
  expect(routineRunLabel({ paused: false, lastError: '等待每日模型预算恢复' })).toBe('等待可用预算');
 });
 it('keeps saved operations separate from structured recovery without exposing the prior exception', () => {
  const value = task({
   status: 'running', replyStatus: 'failed',
   recoveryRetry: { attempt: 2, stage: 'projection', nextAttemptAt: '2026-11-02T16:05:09Z' },
  });
  const html = renderToStaticMarkup(createElement(TaskPanel, { tasks: [value], onCancel() {}, onRetry() {} }));
  expect(html).toContain('计划操作已保存');
  expect(html).toContain('聊天回复失败');
  expect(html).toContain('执行结果已保存，等待同步到聊天');
  expect(html).toContain('11/3 00:05:09');
  expect(html).toContain('上海时间');
  expect(html).not.toContain('ECONNRESET');
  expect(friendlyTaskError(value)).toBeUndefined();
  expect(taskOutcome(value).canRetry).toBe(false);
 });
 for (const stage of ['runtime', 'projection'] as const) {
  for (const replyRetryTaskId of [undefined, 'retry']) {
   it(`${stage} replaces inferred reply generation with one recovery status for saved operations`, () => {
    const value = task({
     status: 'running', replyRetryTaskId,
     recoveryRetry: { attempt: 2, stage, nextAttemptAt: '2026-11-02T16:05:09Z' },
    });
    const html = renderToStaticMarkup(createElement(TaskOutcome, { task: value }));
    const expected = stage === 'projection' ? '执行结果已保存，等待同步到聊天' : '等待恢复执行';
    expect(html).toContain('计划操作已保存');
    expect(html.split(expected)).toHaveLength(2);
    expect(html).not.toContain('聊天回复生成中');
    expect(html).not.toContain('聊天回复重试中');
    expect(taskOutcome(value).replyLabel).toContain(expected);
   });
  }
 }
 it('maps known failures to safe, useful guidance without leaking raw provider errors', () => {
  expect(friendlyTaskError(task({ modelFailure: { kind: 'budget' } }))).toContain('预算');
  expect(friendlyTaskError(task({ modelFailure: { kind: 'timeout' } }))).toContain('超时');
  expect(friendlyTaskError(task({ modelFailure: { kind: 'interrupted' } }))).toContain('中断');
  expect(friendlyTaskError(task({ error: 'model_error: secret provider payload', modelFailure: { kind: 'provider' } }))).not.toContain('secret');
 });
});
