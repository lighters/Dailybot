import {
  MODEL_NOT_CONNECTED_CODE,
  MODEL_UNAVAILABLE_CODE,
  type ModelAvailability,
  type ModelAvailabilityMode as ModelMode,
} from '../../src/contracts/model-availability';

export { MODEL_NOT_CONNECTED_CODE, MODEL_UNAVAILABLE_CODE };
export type { ModelAvailability, ModelMode };

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

function isModelMode(value: unknown): value is ModelMode {
  return value === 'live' || value === 'simulation' || value === 'unconfigured' || value === 'unavailable';
}

/** Combine host `/api/status` mode string with optional structured `modelAvailability`. */
export function availabilityFromMode(
  mode: string,
  availability?: ModelAvailability,
): ModelAvailability | undefined {
  if (availability && isModelMode(availability.mode) && typeof availability.canRun === 'boolean') {
    return availability;
  }
  if (!mode) return undefined;
  if (mode === 'live' || mode === 'simulation') return { mode, canRun: true };
  if (mode === 'unavailable') return { mode: 'unavailable', canRun: false };
  if (mode === 'unconfigured') return { mode: 'unconfigured', canRun: false };
  return undefined;
}

export function isModelAdmissionError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === MODEL_NOT_CONNECTED_CODE || error.code === MODEL_UNAVAILABLE_CODE)
  );
}

export function availabilityFromAdmissionError(error: unknown): ModelAvailability | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.code === MODEL_UNAVAILABLE_CODE) {
    return { mode: 'unavailable', canRun: false, reason: error.message };
  }
  if (error.code === MODEL_NOT_CONNECTED_CODE) {
    return { mode: 'unconfigured', canRun: false, reason: error.message };
  }
  return undefined;
}

export async function api<T>(url: string, body?: unknown, method = 'POST', signal?: AbortSignal): Promise<T> {
  const response = await fetch(
    url,
    body === undefined
      ? method === 'DELETE'
        ? { method, credentials: 'same-origin', signal }
        : { credentials: 'same-origin', signal }
      : {
          method,
          signal,
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const data = await response.json();
  if (!response.ok) {
    const code = typeof data.code === 'string' ? data.code : undefined;
    throw new ApiError(data.error ?? '请求失败，请重试', response.status, code);
  }
  return data;
}

export type FreeModelStatus = { available: boolean; status: 'disconnected' | 'connected' | 'needs_reauth' };
export type FreeUsage =
  | { available: true; used: number; limit: number; service: 'ok' | 'exhausted' | 'paused' }
  | { available: false; message: string };

export const FREE_USAGE_UNAVAILABLE = '暂时无法读取免费额度';

/** Redeem and disconnect answer with the whole /api/models state, so the caller can replace what it shows. */
export function redeemFreeModel<T extends { free: FreeModelStatus }>(code: string): Promise<T> {
  return api<T>('/api/models/free/redeem', { code });
}

export function disconnectFreeModel<T extends { free: FreeModelStatus }>(): Promise<T> {
  return api<T>('/api/models/free', undefined, 'DELETE');
}

/** Whether connect prompts should lead to the invite code; an unanswered check keeps the ordinary 连接模型. */
export async function readFreeModelOffer(): Promise<boolean> {
  try {
    const { free } = await api<{ free: FreeModelStatus }>('/api/models', undefined, 'GET');
    return free.available && free.status !== 'connected';
  } catch {
    return false;
  }
}

// The row must never keep an old count when the host cannot answer, so any failure becomes the unavailable state.
export async function readFreeUsage(): Promise<FreeUsage> {
  try {
    return await api<FreeUsage>('/api/models/free/usage', undefined, 'GET');
  } catch {
    return { available: false, message: FREE_USAGE_UNAVAILABLE };
  }
}
