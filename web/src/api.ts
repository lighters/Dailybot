export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export async function api<T>(url: string, body?: unknown, method = 'POST'): Promise<T> {
  const response = await fetch(
    url,
    body === undefined
      ? method === 'DELETE'
        ? { method, credentials: 'same-origin' }
        : { credentials: 'same-origin' }
      : { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
  );
  const data = await response.json();
  if (!response.ok) throw new ApiError(data.error ?? '请求失败，请重试', response.status);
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
