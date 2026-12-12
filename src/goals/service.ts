import { randomUUID } from 'node:crypto';
import { AppError, isLiveTask, text, type BotDefinition, type TaskRecord } from '../contracts/domain.js';
import {
  GOAL_FIELD_MAX, GOAL_KIND, GOAL_PROGRESS_RUNS, GOAL_TITLE_MAX, type Goal, type GoalAction, type GoalAssignment,
  type GoalActiveRun, type GoalProgress, type GoalProgressRun, type GoalStatus,
} from '../contracts/goals.js';
import { goalDeliveries } from './deliveries.js';
import type { ProductStore } from '../storage/product-store.js';
import type { BotService } from '../bots/service.js';
import type { BotRoutine, WorkspaceService } from '../bots/workspace.js';
import { QUESTION_KIND, type UserQuestion } from '../contracts/questions.js';
import { effectiveQuestion } from '../tasks/questions.js';

const NEXT: Record<GoalAction, { from: readonly GoalStatus[]; to: GoalStatus }> = {
  pause: { from: ['active'], to: 'paused' },
  resume: { from: ['paused'], to: 'active' },
  complete: { from: ['active', 'paused'], to: 'done' },
  end: { from: ['active', 'paused'], to: 'ended' },
};
const OPEN: readonly GoalStatus[] = ['active', 'paused'];
const SETTLED: Record<GoalStatus, string> = { active: '进行中', paused: '已暂停', done: '目标已完成', ended: '目标已结束' };

export type GoalInput = { botId: string; title: string; doneWhen: string; deliverable: string; nextStep: string; sourceTaskId: string };

type Assigned = TaskRecord & { goalAssignment: GoalAssignment };

function runIdentity(task: Assigned): Omit<GoalActiveRun, 'status'> {
  const routine = task.routineExecution;
  return {
    taskId: task.taskId, goalRevision: task.goalAssignment.revision, createdAt: task.createdAt, live: isLiveTask(task),
    kind: routine ? routine.mail ? 'mail' : routine.manual ? 'manual' : 'scheduled' : 'revision',
    ...(routine ? { routine: { id: routine.routineId, name: routine.routineName } } : {}),
  };
}

/** Goals the user confirmed; their state changes only on the user's actions, never on a model's words. */
export class GoalService {
  constructor(private store: ProductStore, private bots: BotService, private workspace: WorkspaceService) {}

  list(): Goal[] {
    return this.store.list<Goal>(GOAL_KIND);
  }

  /** The 目标 panel's goals: like 待处理, an archived assistant's goals are left out and come back when it is restored. */
  listShown(): Goal[] {
    return this.store.listWhere<BotDefinition>('bot', { status: ['active'] })
      .flatMap(bot => this.store.listWhere<Goal>(GOAL_KIND, { botId: bot.botId }));
  }

  get(goalId: string): Goal {
    const goal = this.store.get<Goal>(GOAL_KIND, goalId);
    if (!goal) throw new AppError('目标不存在', 404);
    return goal;
  }

  progress(goalId: string): GoalProgress {
    const goal = this.get(goalId);
    const owner = this.bots.get(goal.botId);
    if (owner.status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
    // Current plan links are for future admissions. They cannot prove ownership of any past task.
    const tasks = this.store.listWhere<TaskRecord>('task', { botId: goal.botId, topLevel: true }).reverse()
      .filter((task): task is Assigned =>
        task.goalAssignment?.goalId === goalId && !task.messageRecalledAt && task.origin !== 'reply'
        && !task.groupId && task.botId === goal.botId && task.botSnapshot.ownerId === owner.ownerId
        && !task.replyRetryOf && !task.simulationRetryOf)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const deliveries = goalDeliveries(this.store, tasks);
    const activeRuns: GoalActiveRun[] = [];
    for (const task of tasks) {
      const status = task.cancellationPending ? 'stopping' : task.status;
      if (status === 'queued' || status === 'running' || status === 'stopping') activeRuns.push({ ...runIdentity(task), status });
    }
    const runs = tasks.slice(0, GOAL_PROGRESS_RUNS).map((task): GoalProgressRun => {
      const question = task.questionId ? this.store.get<UserQuestion>(QUESTION_KIND, task.questionId) : undefined;
      const ownQuestion = question?.questionId === task.questionId && question?.taskId === task.taskId
        && question.botId === task.botId && question.groupId === task.groupId
        ? effectiveQuestion(question, task) : undefined;
      const pendingQuestion = ownQuestion?.status === 'pending'
        ? { questionId: ownQuestion.questionId, title: ownQuestion.title, prompts: ownQuestion.questions.map(item => item.prompt) }
        : undefined;
      return {
        ...runIdentity(task), status: task.status,
        ...(task.cancellationPending ? { cancellationPending: true } : {}),
        ...(pendingQuestion ? { pendingQuestion } : {}),
        ...deliveries.get(task.taskId),
      };
    });
    return { goalId, runs, ...(activeRuns.length ? { activeRuns } : {}) };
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

  /**
   * Adds or removes one of the goal's own assistant's live plans. A plan ticked while the goal is paused pauses now and
   * comes back with the goal; one unticked keeps its state, and the goal no longer resumes it.
   */
  link(goalId: string, expectedRevision: number, routineId: string, linked: boolean): Goal {
    return this.store.transaction(() => {
      const goal = this.current(goalId, expectedRevision);
      // As for act: an archived assistant's goal waits, so its plans are not paused or resumed through it meanwhile.
      if (this.bots.get(goal.botId).status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
      if (goal.status === 'done' || goal.status === 'ended') throw new AppError(SETTLED[goal.status], 409);
      const plan = this.store.get<BotRoutine>('bot-routine', routineId);
      if (linked && (!plan || plan.botId !== goal.botId || plan.deleted)) throw new AppError('计划不存在', 404);
      // One open goal per plan: two goals pausing and resuming the same plan would undo each other.
      const owner = linked && this.store.listWhere<Goal>(GOAL_KIND, { botId: goal.botId })
        .find(other => other.goalId !== goalId && OPEN.includes(other.status) && other.routineIds?.includes(routineId));
      if (owner) throw new AppError(`这个计划已属于目标「${owner.title}」`, 409);
      const others = (goal.routineIds ?? []).filter(id => id !== routineId);
      let pausedRoutineIds = (goal.pausedRoutineIds ?? []).filter(id => id !== routineId);
      if (linked && plan && goal.status === 'paused' && !plan.paused) {
        this.workspace.setRoutineInTransaction(goal.botId, routineId, true, goal.goalId);
        pausedRoutineIds = [...pausedRoutineIds, routineId];
      } else if (linked && goal.pausedRoutineIds?.includes(routineId)) {
        pausedRoutineIds = [...pausedRoutineIds, routineId];
      }
      const next: Goal = {
        ...goal, routineIds: linked ? [...others, routineId] : others, pausedRoutineIds, revision: goal.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      this.store.put(GOAL_KIND, goalId, next);
      return next;
    });
  }

  /**
   * The user's own change of a goal's state. Pausing, completing or ending it pauses its live plans in the same
   * transaction, so no new run starts for it; resuming resumes only the plans that pause stopped.
   */
  act(goalId: string, expectedRevision: number, action: GoalAction): Goal {
    return this.store.transaction(() => {
      const goal = this.current(goalId, expectedRevision);
      if (this.bots.get(goal.botId).status !== 'active') throw new AppError('请先恢复归档 Bot', 409);
      const step = NEXT[action];
      if (!step.from.includes(goal.status)) {
        throw new AppError(goal.status === 'done' || goal.status === 'ended' ? SETTLED[goal.status] : `目标${SETTLED[goal.status]}`, 409);
      }
      const plans = (goal.routineIds ?? []).map(id => this.store.get<BotRoutine>('bot-routine', id))
        .filter((plan): plan is BotRoutine => Boolean(plan && plan.botId === goal.botId && !plan.deleted));
      let pausedRoutineIds = goal.pausedRoutineIds ?? [];
      if (step.to === 'active') {
        const held: string[] = [];
        // A plan the user paused or resumed since then carries no mark: it is theirs now and keeps its state.
        for (const plan of plans.filter(p => pausedRoutineIds.includes(p.id) && p.paused && p.pausedByGoal === goal.goalId)) {
          // A plan that cannot run again (past its end date, its skill archived) stays paused; the goal keeps it in
          // pausedRoutineIds, so the goal page names it and a later pause and resume tries it again.
          try {
            this.workspace.setRoutineInTransaction(goal.botId, plan.id, false);
          } catch (err) {
            if (!(err instanceof AppError)) throw err;
            held.push(plan.id);
          }
        }
        pausedRoutineIds = held;
      } else {
        const running = plans.filter(plan => !plan.paused);
        for (const plan of running) this.workspace.setRoutineInTransaction(goal.botId, plan.id, true, goal.goalId);
        pausedRoutineIds = [...pausedRoutineIds, ...running.map(plan => plan.id)];
      }
      const now = new Date().toISOString();
      const settled = step.to === 'done' || step.to === 'ended' ? { settledAt: now } : {};
      const next: Goal = { ...goal, status: step.to, revision: goal.revision + 1, updatedAt: now, pausedRoutineIds, ...settled };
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
