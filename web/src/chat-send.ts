/** What a chat send posts; kept whole so an unresolved send can be repeated exactly (store.once on the host). */
export type ChatRequest = {
  content: string; requestId: string; noteIds?: string[]; attachmentIds?: string[]; revisionOf?: string; quoteMessageId?: string;
};
export type PendingSend = { fingerprint: string; id: string; body?: ChatRequest };

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const strings = (value: unknown) => value === undefined || (Array.isArray(value) && value.every(item => typeof item === 'string'));
const text = (value: unknown) => value === undefined || typeof value === 'string';

function chatRequest(value: unknown): value is ChatRequest {
  return record(value) && typeof value.content === 'string' && typeof value.requestId === 'string'
    && strings(value.noteIds) && strings(value.attachmentIds) && text(value.revisionOf) && text(value.quoteMessageId);
}

/** The stored send of a chat; one from before the body was kept still reuses its id but cannot be replayed whole. */
export function readPendingSend(raw: string | null): PendingSend | undefined {
  if (!raw) return undefined;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  if (!record(value) || typeof value.fingerprint !== 'string' || typeof value.id !== 'string') return undefined;
  return { fingerprint: value.fingerprint, id: value.id, ...(chatRequest(value.body) ? { body: value.body } : {}) };
}

/**
 * Whether a refused replay of a stored send means it never got in, so it can be dropped. The host answers an admitted
 * request from its cache before any check, so a refusal from the route means no admission; a 401 or 403 comes from
 * device access before the route runs and says nothing, and a 5xx says nothing either.
 */
export function settlesPending(status: number): boolean {
  return status >= 400 && status < 500 && status !== 401 && status !== 403;
}
