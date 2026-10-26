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

/** What a task of the goal's assistant is told about its open goals, frozen at admission. */
export type GoalSnapshot = Pick<Goal, 'goalId' | 'revision' | 'title' | 'doneWhen' | 'deliverable' | 'nextStep'>;

/** A goal as a task carries it. */
export function goalSnapshot({ goalId, revision, title, doneWhen, deliverable, nextStep }: Goal): GoalSnapshot {
  return { goalId, revision, title, doneWhen, deliverable, nextStep };
}
