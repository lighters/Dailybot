import { AppError } from './domain.js';

export type ModelAvailabilityMode = 'live' | 'simulation' | 'unconfigured' | 'unavailable';

export interface ModelAvailability {
  mode: ModelAvailabilityMode;
  canRun: boolean;
  reason?: string;
}

export const MODEL_NOT_CONNECTED_CODE = 'MODEL_NOT_CONNECTED' as const;
export const MODEL_UNAVAILABLE_CODE = 'MODEL_UNAVAILABLE' as const;

export type ModelAdmissionErrorCode =
  | typeof MODEL_NOT_CONNECTED_CODE
  | typeof MODEL_UNAVAILABLE_CODE;

export const MODEL_NOT_CONNECTED_MESSAGE = '请先连接一个可用的模型服务';
export const MODEL_UNAVAILABLE_MESSAGE = '当前没有可用的模型路由，请检查模型连接或授权状态';

/** Structured HTTP 409 refusal thrown when no runnable model or simulation fallback is available. */
export class ModelAdmissionError extends AppError {
  declare public code: ModelAdmissionErrorCode;

  constructor(code: ModelAdmissionErrorCode, message: string) {
    super(message, 409, code);
    this.code = code;
  }
}

export function modelAdmissionError(availability: ModelAvailability): ModelAdmissionError {
  if (availability.mode === 'unavailable') {
    return new ModelAdmissionError(MODEL_UNAVAILABLE_CODE, availability.reason ?? MODEL_UNAVAILABLE_MESSAGE);
  }
  return new ModelAdmissionError(MODEL_NOT_CONNECTED_CODE, availability.reason ?? MODEL_NOT_CONNECTED_MESSAGE);
}

export function assertModelAdmissible(availability: ModelAvailability): void {
  if (!availability.canRun) throw modelAdmissionError(availability);
}
