import type { ActionProposal } from './domain.js';

export type WeeklyResults = { from: string; through: string; completed: number; adopted: number };

export interface ResultPractice {
  eligible: boolean;
  adopted?: boolean;
  suggestion?: string;
  proposal?: ActionProposal;
}

export const PRACTICE_ACTIONS = ['adopt', 'undo', 'draft'] as const;
export type PracticeChange = { action: typeof PRACTICE_ACTIONS[number]; version: number };
