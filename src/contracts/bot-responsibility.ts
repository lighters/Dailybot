import type { TaskRecord } from './domain.js';
import type { Goal } from './goals.js';
import type { Deliverable } from './deliverable.js';

export const RESPONSIBILITY_GOALS_MAX = 3;
export const RESPONSIBILITY_TEXT_MAX = 120;
export type ResponsibilityTask = Pick<TaskRecord,
  'taskId' | 'prompt' | 'status' | 'phase' | 'createdAt' | 'origin' | 'routineResult' | 'replyStatus' |
  'replyRetryOf' | 'replyRetryTaskId' | 'recoveredAt'
> & { simulation: boolean; waiting: boolean };

/** Read from the existing records on each details request; never persisted as another work state. */
export interface BotResponsibility {
  goals: Pick<Goal, 'goalId' | 'title' | 'status'>[];
  goalsOmitted: number;
  latestTask?: ResponsibilityTask;
  latestSaved?: Pick<Deliverable, 'id' | 'taskId' | 'title' | 'version' | 'createdAt'> & { simulation: boolean };
  pendingCount: number;
  nextPending?: { label: string; summary: string; group: boolean };
  unseenCount: number;
}

const string = { type: 'string' };
const count = { type: 'integer', minimum: 0 };
export const BOT_RESPONSIBILITY_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['goals', 'goalsOmitted', 'pendingCount', 'unseenCount'],
  properties: {
    goals: {
      type: 'array', maxItems: RESPONSIBILITY_GOALS_MAX,
      items: {
        type: 'object', additionalProperties: false, required: ['goalId', 'title', 'status'],
        properties: { goalId: string, title: string, status: { type: 'string', enum: ['active', 'paused', 'done', 'ended'] } },
      },
    },
    goalsOmitted: count, pendingCount: count, unseenCount: count,
    nextPending: {
      type: 'object', additionalProperties: false, required: ['label', 'summary', 'group'],
      properties: {
        label: string, summary: { type: 'string', maxLength: RESPONSIBILITY_TEXT_MAX }, group: { type: 'boolean' },
      },
    },
    latestTask: {
      type: 'object', additionalProperties: false,
      required: ['taskId', 'prompt', 'status', 'phase', 'createdAt', 'simulation', 'waiting'],
      properties: {
        taskId: string, prompt: { type: 'string', maxLength: RESPONSIBILITY_TEXT_MAX }, phase: string, createdAt: string,
        recoveredAt: string,
        status: { type: 'string', enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'] },
        origin: { type: 'string', enum: ['chat', 'routine', 'reply', 'delegation', 'group'] },
        simulation: { type: 'boolean' }, waiting: { type: 'boolean' },
        replyStatus: { type: 'string', enum: ['retrying', 'succeeded', 'failed'] },
        replyRetryOf: string, replyRetryTaskId: string,
        routineResult: {
          type: 'object', additionalProperties: false, required: ['action', 'summary'],
          properties: { action: string, routineId: string, summary: string },
        },
      },
    },
    latestSaved: {
      type: 'object', additionalProperties: false, required: ['id', 'taskId', 'title', 'version', 'createdAt', 'simulation'],
      properties: {
        id: string, taskId: string, title: string, version: { type: 'integer', minimum: 1 }, createdAt: string,
        simulation: { type: 'boolean' },
      },
    },
  },
};
