/** What a chat send posts; kept with its request id so a send whose answer was lost can be looked up on the host. */
export type ChatRequest = {
  content: string; requestId: string; noteIds?: string[]; attachmentIds?: string[]; revisionOf?: string; quoteMessageId?: string;
};
export type PendingSend = { fingerprint: string; id: string; body?: ChatRequest; savedAt?: number };
/** A lost send older than this is no longer settled: a later message with the same words is the user's new one. */
export const PENDING_SEND_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const strings = (value: unknown) => value === undefined || (Array.isArray(value) && value.every(item => typeof item === 'string'));
const text = (value: unknown) => value === undefined || typeof value === 'string';

function chatRequest(value: unknown): value is ChatRequest {
  return record(value) && typeof value.content === 'string' && typeof value.requestId === 'string'
    && strings(value.noteIds) && strings(value.attachmentIds) && text(value.revisionOf) && text(value.quoteMessageId);
}

/** The stored send of a chat; one from before the body was kept still reuses its id but is never looked up. */
export function readPendingSend(raw: string | null): PendingSend | undefined {
  if (!raw) return undefined;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  if (!record(value) || typeof value.fingerprint !== 'string' || typeof value.id !== 'string') return undefined;
  return {
    fingerprint: value.fingerprint, id: value.id, ...(chatRequest(value.body) ? { body: value.body } : {}),
    ...(typeof value.savedAt === 'number' ? { savedAt: value.savedAt } : {}),
  };
}

export const pendingFresh = (saved: PendingSend | undefined, now: number) =>
  saved?.savedAt !== undefined && now - saved.savedAt < PENDING_SEND_MAX_AGE_MS;

const within = (part: string[] | undefined, whole: string[] | undefined) => (part ?? []).every(id => whole?.includes(id));

/**
 * Whether a draft is the stored send that got in. After a reload its used-up files and its material choice are gone,
 * so a draft with less than the stored send is the same message; anything it adds or changes was never sent.
 */
export function draftAlreadySent(sent: ChatRequest, draft: Omit<ChatRequest, 'requestId'>) {
  return draft.content === sent.content
    && within(draft.attachmentIds, sent.attachmentIds)
    && (draft.noteIds === undefined || (within(draft.noteIds, sent.noteIds) && within(sent.noteIds, draft.noteIds)))
    && (draft.quoteMessageId === undefined || draft.quoteMessageId === sent.quoteMessageId)
    && (draft.revisionOf === undefined || draft.revisionOf === sent.revisionOf);
}
