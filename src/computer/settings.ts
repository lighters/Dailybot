import { AppError } from '../contracts/domain.js';
import type { ProductStore } from '../storage/product-store.js';

export type ExecutionMode = 'always' | 'ask' | 'off';
export interface ComputerSettings {
  execution: ExecutionMode;
  commandTimeoutMinutes: number;
}

export const COMMAND_TIMEOUT_MIN_MINUTES = 1;
export const COMMAND_TIMEOUT_MAX_MINUTES = 30;
export const COMMAND_TIMEOUT_DEFAULT_MINUTES = 5;
const DEFAULT_SETTINGS: Readonly<ComputerSettings> = {
  execution: 'ask',
  commandTimeoutMinutes: COMMAND_TIMEOUT_DEFAULT_MINUTES,
};
const MODES: readonly ExecutionMode[] = ['always', 'ask', 'off'];
const SETTINGS_ID = 'computer';
const INVALID = '电脑设置无效';

export function readComputerSettings(store: ProductStore): ComputerSettings {
  return { ...DEFAULT_SETTINGS, ...store.get<Partial<ComputerSettings>>('settings', SETTINGS_ID) };
}

export function updateComputerSettings(store: ProductStore, input: unknown): ComputerSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError(INVALID);
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some(key => key !== 'execution' && key !== 'commandTimeoutMinutes')) {
    throw new AppError(INVALID);
  }
  const next = readComputerSettings(store);
  if (value.execution !== undefined) {
    const mode = MODES.find(m => m === value.execution);
    if (!mode) throw new AppError(INVALID);
    next.execution = mode;
  }
  if (value.commandTimeoutMinutes !== undefined) {
    const minutes = value.commandTimeoutMinutes;
    if (
      typeof minutes !== 'number' ||
      !Number.isInteger(minutes) ||
      minutes < COMMAND_TIMEOUT_MIN_MINUTES ||
      minutes > COMMAND_TIMEOUT_MAX_MINUTES
    ) {
      throw new AppError(INVALID);
    }
    next.commandTimeoutMinutes = minutes;
  }
  store.put('settings', SETTINGS_ID, next);
  return next;
}
