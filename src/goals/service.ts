import { randomUUID } from 'node:crypto';
import { AppError, text } from '../contracts/domain.js';
import {
  GOAL_FIELD_MAX, GOAL_KIND, GOAL_TITLE_MAX, type Goal, type GoalAction, type GoalStatus,
} from '../contracts/goals.js';
import type { ProductStore } from '../storage/product-store.js';
import type { BotService } from '../bots/service.js';

const NEXT: Record<GoalAction, { from: readonly GoalStatus[]; to: GoalStatus }> = {
  pause: { from: ['active'], to: 'paused' },
  resume: { from: ['paused'], to: 'active' },
  complete: { from: ['active', 'paused'], to: 'done' },
  end: { from: ['active', 'paused'], to: 'ended' },
};
const SETTLED: Record<GoalStatus, string> = { active: '进行中', paused: '已暂停', done: '目标已完成', ended: '目标已结束' };

export type GoalInput = { botId: string; title: string; doneWhen: string; deliverable: string; nextStep: string; sourceTaskId: string };

/** Goals the user confirmed; their state changes only on the user's actions, never on a model's words. */
export class GoalService {
  constructor(private store: ProductStore, private bots: BotService) {}

  list(): Goal[] {
    return this.store.list<Goal>(GOAL_KIND);
  }

  get(goalId: string): Goal {
    const goal = this.store.get<Goal>(GOAL_KIND, goalId);
    if (!goal) throw new AppError('目标不存在', 404);
    return goal;
  }

  create(input: GoalInput, requestId: string): Goal {
    const fields = {
      title: text(input.title, '目标', GOAL_TITLE_MAX),
      doneWhen: text(input.doneWhen, '完成条件', GOAL_FIELD_MAX),
      deliverable: text(input.deliverable, '每次交付', GOAL_FIELD_MAX),
      nextStep: text(input.nextStep, '下一步', GOAL_FIELD_MAX),
    };
    return this.store.once(`goal:${requestId}`, JSON.stringify({ botId: input.botId, ...fields }), () => {
      if (this.bots.get(input.botId).status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
      const now = new Date().toISOString();
      const goal: Goal = {
        goalId: randomUUID(), botId: input.botId, ...fields, status: 'active', revision: 1, sourceTaskId: input.sourceTaskId,
        createdAt: now, updatedAt: now,
      };
      this.store.put(GOAL_KIND, goal.goalId, goal);
      return goal;
    });
  }

  /** The user's own change of a goal's state; linking plans to a goal waits for the entry direction (R7-01). */
  act(goalId: string, expectedRevision: number, action: GoalAction): Goal {
    return this.store.transaction(() => {
      const goal = this.current(goalId, expectedRevision);
      if (this.bots.get(goal.botId).status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
      const step = NEXT[action];
      if (!step.from.includes(goal.status)) {
        throw new AppError(goal.status === 'done' || goal.status === 'ended' ? SETTLED[goal.status] : `目标${SETTLED[goal.status]}`, 409);
      }
      const now = new Date().toISOString();
      const settled = step.to === 'done' || step.to === 'ended' ? { settledAt: now } : {};
      const next: Goal = { ...goal, status: step.to, revision: goal.revision + 1, updatedAt: now, ...settled };
      this.store.put(GOAL_KIND, goalId, next);
      return next;
    });
  }

  private current(goalId: string, expectedRevision: number): Goal {
    const goal = this.get(goalId);
    if (!Number.isInteger(expectedRevision) || goal.revision !== expectedRevision) {
      throw new AppError('目标已更新，请重新读取后再操作', 409);
    }
    return goal;
  }
}
