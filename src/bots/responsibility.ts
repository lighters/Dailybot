import type { Application } from '../app/bootstrap.js';
import {
  RESPONSIBILITY_GOALS_MAX, RESPONSIBILITY_TEXT_MAX, type BotResponsibility,
} from '../contracts/bot-responsibility.js';
import type { Deliverable } from '../contracts/deliverable.js';
import { isLiveTask } from '../contracts/domain.js';
import { GOAL_KIND, type Goal } from '../contracts/goals.js';
import { pendingItems } from '../tasks/pending.js';

function preview(value: string): string {
  const characters = Array.from(value);
  return characters.length > RESPONSIBILITY_TEXT_MAX
    ? `${characters.slice(0, RESPONSIBILITY_TEXT_MAX - 1).join('')}…` : value;
}

function latestSaved(app: Application, botId: string, results: readonly Deliverable[]) {
  const saved = results.filter(result => result.excluded === false).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const { id, taskId, title, version, createdAt } of saved) {
    const task = app.store.taskForResponsibility(botId, taskId);
    if (task?.status === 'succeeded' && task.taskId === taskId) {
      return { id, taskId, title, version, createdAt, simulation: !isLiveTask(task) };
    }
  }
}

/** Reuse the results and notifications already read for this assistant's details. */
export function botResponsibility(
  app: Application, botId: string, results: readonly Deliverable[], deliveries: Record<string, { seenAt?: string }>,
): BotResponsibility {
  const goals = app.store.listWhere<Goal>(GOAL_KIND, { botId })
    .filter(goal => goal.status === 'active' || goal.status === 'paused')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.goalId.localeCompare(a.goalId));
  const pending = pendingItems(app.store, app.questions, app.computer.commands).filter(item => item.botId === botId);
  const latest = app.store.taskForResponsibility(botId);
  const saved = latestSaved(app, botId, results);
  return {
    goals: goals.slice(0, RESPONSIBILITY_GOALS_MAX).map(({ goalId, title, status }) => ({ goalId, title, status })),
    goalsOmitted: Math.max(0, goals.length - RESPONSIBILITY_GOALS_MAX),
    pendingCount: pending.length,
    ...(pending[0] ? { nextPending: {
      label: pending[0].label, summary: preview(pending[0].summary), group: Boolean(pending[0].groupId),
    } } : {}),
    unseenCount: Object.values(deliveries).filter(delivery => !delivery.seenAt).length,
    ...(latest ? { latestTask: {
      taskId: latest.taskId, prompt: preview(latest.prompt), status: latest.status, phase: latest.phase, createdAt: latest.createdAt,
      origin: latest.origin, routineResult: latest.routineResult, replyStatus: latest.replyStatus,
      replyRetryOf: latest.replyRetryOf, replyRetryTaskId: latest.replyRetryTaskId, recoveredAt: latest.recoveredAt,
      simulation: !isLiveTask(latest),
      waiting: pending.some(item => item.taskId === latest.taskId),
    } } : {}),
    ...(saved ? { latestSaved: saved } : {}),
  };
}
