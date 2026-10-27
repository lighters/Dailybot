import { AppError } from '../contracts/domain.js';
import type { ProductStore } from '../storage/product-store.js';

export type ExecutionMode = 'always' | 'ask' | 'off';
export interface ComputerSettings {
  execution: ExecutionMode;
  commandTimeoutMinutes: number;
  /** How long a confirmation made while the user is away (a plan run, a handed-off subtask) waits before it expires. */
  unattendedApprovalMinutes: number;
}

export const COMMAND_TIMEOUT_MIN_MINUTES = 1;
export const COMMAND_TIMEOUT_MAX_MINUTES = 30;
const COMMAND_TIMEOUT_DEFAULT_MINUTES = 5;
// Dailybot calls the user back with a notification, so the default is a day rather than Grok Bot's ten minutes.
export const UNATTENDED_APPROVAL_MIN_MINUTES = 10;
export const UNATTENDED_APPROVAL_MAX_MINUTES = 7 * 24 * 60;
const UNATTENDED_APPROVAL_DEFAULT_MINUTES = 24 * 60;
const DEFAULT_SETTINGS: Readonly<ComputerSettings> = {
  execution: 'ask',
  commandTimeoutMinutes: COMMAND_TIMEOUT_DEFAULT_MINUTES,
  unattendedApprovalMinutes: UNATTENDED_APPROVAL_DEFAULT_MINUTES,
};
const KEYS: readonly string[] = Object.keys(DEFAULT_SETTINGS);
const MODES: readonly ExecutionMode[] = ['always', 'ask', 'off'];
const SETTINGS_ID = 'computer';
const INVALID = '电脑设置无效';
export const UNATTENDED_APPROVAL_INVALID = '无人在场时的确认时限应在 10 分钟到 7 天之间';

function integerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

export function readComputerSettings(store: ProductStore): ComputerSettings {
  return { ...DEFAULT_SETTINGS, ...store.get<Partial<ComputerSettings>>('settings', SETTINGS_ID) };
}

export function updateComputerSettings(store: ProductStore, input: unknown): ComputerSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError(INVALID);
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some(key => !KEYS.includes(key))) throw new AppError(INVALID);
  const next = readComputerSettings(store);
  if (value.execution !== undefined) {
    const mode = MODES.find(m => m === value.execution);
    if (!mode) throw new AppError(INVALID);
    next.execution = mode;
  }
  if (value.commandTimeoutMinutes !== undefined) {
    const minutes = value.commandTimeoutMinutes;
    if (!integerIn(minutes, COMMAND_TIMEOUT_MIN_MINUTES, COMMAND_TIMEOUT_MAX_MINUTES)) throw new AppError(INVALID);
    next.commandTimeoutMinutes = minutes;
  }
  if ('unattendedApprovalMinutes' in value) {
    const minutes = value.unattendedApprovalMinutes;
    if (!integerIn(minutes, UNATTENDED_APPROVAL_MIN_MINUTES, UNATTENDED_APPROVAL_MAX_MINUTES)) {
      throw new AppError(UNATTENDED_APPROVAL_INVALID);
    }
    next.unattendedApprovalMinutes = minutes;
  }
  store.put('settings', SETTINGS_ID, next);
  return next;
}
