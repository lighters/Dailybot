import type { Application } from '../app/bootstrap.js';
import {
  RESPONSIBILITY_GOALS_MAX, RESPONSIBILITY_TEXT_MAX, type BotResponsibility,
} from '../contracts/bot-responsibility.js';
import { isLiveTask } from '../contracts/domain.js';
import { GOAL_KIND, type Goal } from '../contracts/goals.js';
import { pendingItems } from '../tasks/pending.js';

function preview(value: string): string {
  const characters = Array.from(value);
  return characters.length > RESPONSIBILITY_TEXT_MAX
    ? `${characters.slice(0, RESPONSIBILITY_TEXT_MAX - 1).join('')}…` : value;
}

/** Uses the same goals, cards, task results and notification records as their existing panels. */
export function botResponsibility(app: Application, botId: string): BotResponsibility {
  const goals = app.store.listWhere<Goal>(GOAL_KIND, { botId })
    .filter(goal => goal.status === 'active' || goal.status === 'paused')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.goalId.localeCompare(a.goalId));
  const pending = pendingItems(app.store, app.questions, app.computer.commands).filter(item => item.botId === botId);
  const tasks = app.tasks.list(botId).filter(task => !task.messageRecalledAt && task.origin !== 'summary');
  const latest = tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
  const visibleTasks = new Map(tasks.map(task => [task.taskId, task]));
  const saved = app.deliverables.list('', new Map(), { botId, selection: 'saved' }, result =>
    visibleTasks.get(result.taskId)?.status === 'succeeded')[0];
  return {
    goals: goals.slice(0, RESPONSIBILITY_GOALS_MAX).map(({ goalId, title, status }) => ({ goalId, title, status })),
    goalsOmitted: Math.max(0, goals.length - RESPONSIBILITY_GOALS_MAX),
    pendingCount: pending.length,
    ...(pending[0] ? { nextPending: {
      label: pending[0].label, summary: preview(pending[0].summary), group: Boolean(pending[0].groupId),
    } } : {}),
    unseenCount: Object.values(app.notifications.deliveriesForBot(botId)).filter(delivery => !delivery.seenAt).length,
    ...(latest ? { latestTask: {
      taskId: latest.taskId, prompt: preview(latest.prompt), status: latest.status, phase: latest.phase, createdAt: latest.createdAt,
      origin: latest.origin, routineResult: latest.routineResult, replyStatus: latest.replyStatus,
      replyRetryOf: latest.replyRetryOf, replyRetryTaskId: latest.replyRetryTaskId, recoveredAt: latest.recoveredAt,
      simulation: !isLiveTask(latest),
      waiting: pending.some(item => item.taskId === latest.taskId),
    } } : {}),
    ...(saved ? { latestSaved: {
      id: saved.id, taskId: saved.taskId, title: saved.title, version: saved.version, createdAt: saved.createdAt,
      simulation: !isLiveTask(visibleTasks.get(saved.taskId)!),
    } } : {}),
  };
}
