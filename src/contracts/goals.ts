import type { TaskStatus } from './domain.js';

/** A goal (R7-01): something the user asked an assistant to keep pushing, created only from a card the user confirms. */
export const GOAL_KIND = 'goal';
export const GOAL_TITLE_MAX = 60;
/** 完成条件、每次交付、下一步: one sentence each. */
export const GOAL_FIELD_MAX = 200;
export type GoalStatus = 'active' | 'paused' | 'done' | 'ended';
export type GoalAction = 'pause' | 'resume' | 'complete' | 'end';
export const GOAL_ACTIONS: readonly GoalAction[] = ['pause', 'resume', 'complete', 'end'];

export interface Goal {
  goalId: string;
  botId: string;
  title: string;
  doneWhen: string;
  deliverable: string;
  nextStep: string;
  status: GoalStatus;
  revision: number;
  /** The request that made the card. */
  sourceTaskId: string;
  /** Plans of the goal's assistant that work for it; pausing or ending the goal pauses them. */
  routineIds?: string[];
  /** The plans pausing the goal paused (not ones already paused by the user); resuming the goal resumes only these. */
  pausedRoutineIds?: string[];
  createdAt: string;
  updatedAt: string;
  /** When it was completed or ended. */
  settledAt?: string;
}

/** The goal this task worked for at admission, independent of later plan relations or goal changes. */
export interface GoalAssignment {
  goalId: string;
  revision: number;
}

/** Explicit choice in the new plan form. The revision is the one the user reviewed, before linking. */
export type RoutineGoalChoice = { goalId: string; expectedRevision: number };

export const GOAL_PROGRESS_RUNS = 10;
export interface GoalDelivery {
  id: string;
  title: string;
  rootId: string;
  version: number;
}

export interface GoalComparison {
  routineId: string;
  routineName: string;
  /** Periods are ordered by original admission. A later edit never creates a new period. */
  startedAt: string;
  previous: GoalDelivery & { taskId: string; startedAt: string };
}

export interface GoalProgressRun {
  taskId: string;
  goalRevision: number;
  createdAt: string;
  status: TaskStatus;
  cancellationPending?: true;
  live: boolean;
  kind: 'scheduled' | 'manual' | 'mail' | 'revision';
  routine?: { id: string; name: string };
  /** A still-actionable original card; Task status remains the actual execution result. */
  pendingQuestion?: { questionId: string; title: string; prompts: string[] };
  /** Only a published Page or a selected result, never an automatic candidate. */
  deliverable?: GoalDelivery;
  comparison?: GoalComparison;
}

export type GoalActiveRun = Pick<GoalProgressRun, 'taskId' | 'createdAt' | 'goalRevision' | 'live' | 'kind' | 'routine'> & {
  status: 'queued' | 'running' | 'stopping';
};

export interface GoalProgress {
  goalId: string;
  runs: GoalProgressRun[];
  /** Ongoing work stays reachable even when it predates the most recent admissions. */
  activeRuns?: GoalActiveRun[];
}

/** What a task of the goal's assistant is told about its open goals, frozen at admission. */
export type GoalSnapshot = Pick<Goal, 'goalId' | 'revision' | 'title' | 'doneWhen' | 'deliverable' | 'nextStep'>;

/** A goal as a task carries it. */
function goalSnapshot({ goalId, revision, title, doneWhen, deliverable, nextStep }: Goal): GoalSnapshot {
  return { goalId, revision, title, doneWhen, deliverable, nextStep };
}

/** Open goals one task carries, newest first; their text fields together stay within the budget. */
export const GOAL_CONTEXT_MAX = 5;
export const GOAL_CONTEXT_CHARACTERS = 2000;

/**
 * The goals a task freezes: the most recently changed first, stopping before the count or the budget is passed; omitted
 * is how many open goals were left out.
 */
export function frozenGoals(goals: readonly Goal[]): { goals: GoalSnapshot[]; omitted: number } {
  const newest = [...goals].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.goalId.localeCompare(a.goalId));
  const kept: GoalSnapshot[] = [];
  let characters = 0;
  for (const goal of newest.slice(0, GOAL_CONTEXT_MAX)) {
    const size = goal.title.length + goal.doneWhen.length + goal.deliverable.length + goal.nextStep.length;
    if (characters + size > GOAL_CONTEXT_CHARACTERS) break;
    characters += size;
    kept.push(goalSnapshot(goal));
  }
  return { goals: kept, omitted: goals.length - kept.length };
}
