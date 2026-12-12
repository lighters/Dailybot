import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { BotService } from '../src/bots/service.js';
import { WorkspaceService } from '../src/bots/workspace.js';
import { GoalService } from '../src/goals/service.js';
import { ProductStore } from '../src/storage/product-store.js';
import { Dispatcher } from '../src/tasks/dispatcher.js';
import { TaskService } from '../src/tasks/service.js';
import { GoalActiveRuns } from '../web/src/GoalActiveRuns';

test('a fresh goal view offers an explicit retry when the runtime failed after persisting a stop', async () => {
  const store = new ProductStore(':memory:');
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const workspace = new WorkspaceService(store, tasks, bots);
  workspace.close();
  const goals = new GoalService(store, bots, workspace);
  const cancel = vi.fn(async () => {}).mockRejectedValueOnce(new Error('interrupted'));
  const dispatcher = new Dispatcher(tasks, {
    cancel, async run() { throw new Error('unexpected admission'); }, async mappingCount() { return 0; }, async close() {},
  }, store, {});
  try {
    const { botId } = bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'bot').bot;
    const created = goals.create({
      botId, title: '评审', deliverable: '纪要', doneWhen: '完成评审', nextStep: '整理记录', sourceTaskId: 'source',
    }, 'goal');
    const plan = workspace.createRoutine(botId, { name: '周报', prompt: '整理记录', intervalMinutes: 60, requestId: 'plan' });
    const goal = goals.link(created.goalId, created.revision, plan.id, true);
    const { taskId } = workspace.runRoutineNow(botId, plan.id, 'first');
    await expect(dispatcher.cancel(taskId)).rejects.toThrow('interrupted');
    const active = goals.progress(goal.goalId).activeRuns;
    expect(active?.[0]).toMatchObject({ taskId, status: 'stopping' });
    const html = renderToStaticMarkup(createElement(GoalActiveRuns, { goal, active, refresh() {}, onOpenRun() {} }));
    expect(html).toContain('正在停止');
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>重试停止<\/button>/u);
    expect(html).not.toContain('已停止');
    expect(cancel).toHaveBeenCalledTimes(1);
    await dispatcher.cancel(taskId);
    expect(tasks.get(taskId)).toMatchObject({ status: 'cancelled', cancellationPending: false });
    expect(goals.progress(goal.goalId).activeRuns).toBeUndefined();
    expect(workspace.runRoutineNow(botId, plan.id, 'next').taskId).not.toBe(taskId);
  } finally {
    await dispatcher.close();
    store.close();
  }
});
