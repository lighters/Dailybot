import { DIGEST_ITEMS_MAX } from '../../src/contracts/digest';
import { isAppSource, sameAppSource, type AppSource } from '../../src/contracts/app-source';
import type { TaskRecord } from '../../src/contracts/domain';
import { record } from './pending-send';
import type { PageReferenceInput } from '../../src/contracts/pages';

/** What a chat send posts; kept with its request id so a send whose answer was lost can be looked up on the host. */
export type ChatRequest = {
  content: string; requestId: string; noteIds?: string[]; attachmentIds?: string[]; revisionOf?: string; quoteMessageId?: string;
  digestItemIndex?: number;
  pageReference?: PageReferenceInput;
  appSource?: AppSource;
};
export type PendingSend = { fingerprint: string; id: string; body?: ChatRequest; savedAt?: number };
const strings = (value: unknown) => value === undefined || (Array.isArray(value) && value.every(item => typeof item === 'string'));
const text = (value: unknown) => value === undefined || typeof value === 'string';

function chatRequest(value: unknown): value is ChatRequest {
  if (!record(value)) return false;
  if (value.appSource !== undefined && !isAppSource(value.appSource)) return false;
  const reference = value.pageReference;
  const validReference = reference === undefined || (record(reference) && typeof reference.id === 'string'
    && reference.id.length > 0 && typeof reference.version === 'number'
    && Number.isSafeInteger(reference.version) && reference.version > 0);
  if (!validReference || (reference !== undefined && value.revisionOf !== undefined)) return false;
  const index = value.digestItemIndex;
  const item = index === undefined || (typeof value.quoteMessageId === 'string' && typeof index === 'number'
    && Number.isInteger(index) && index >= 0 && index < DIGEST_ITEMS_MAX);
  return item && typeof value.content === 'string' && typeof value.requestId === 'string'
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

const within = (part: string[] | undefined, whole: string[] | undefined) => (part ?? []).every(id => whole?.includes(id));

/**
 * Whether a draft is the stored send that got in. After a reload its used-up files and its material choice are gone,
 * so a draft with less than the stored send is the same message; anything it adds or changes was never sent.
 */
export function draftAlreadySent(sent: ChatRequest, draft: Omit<ChatRequest, 'requestId'>) {
  return draft.content === sent.content
    && sameAppSource(sent.appSource, draft.appSource)
    && within(draft.attachmentIds, sent.attachmentIds)
    && (draft.noteIds === undefined || (within(draft.noteIds, sent.noteIds) && within(sent.noteIds, draft.noteIds)))
    && (draft.quoteMessageId === undefined || (draft.quoteMessageId === sent.quoteMessageId
      && draft.digestItemIndex === sent.digestItemIndex))
    && (draft.revisionOf === undefined || draft.revisionOf === sent.revisionOf)
    && (draft.pageReference === undefined || (draft.pageReference.id === sent.pageReference?.id
      && draft.pageReference.version === sent.pageReference.version));
}

/**
 * What 重新发送 posts. The request id is one per message, so a second click after a lost response replays the first
 * send instead of admitting another. The host restores the original scope for personal messages. A plan run's or
 * hand-off's words go out as a new message, so carry the same app restriction for the host to check again.
 */
export function resendRequest(task: Pick<TaskRecord, 'taskId' | 'prompt' | 'origin' | 'parentTaskId' | 'appSource'>) {
  const own = (task.origin ?? 'chat') === 'chat' && !task.parentTaskId;
  const context = own ? { resendOf: task.taskId } : task.appSource ? { appSource: task.appSource } : {};
  return { content: task.prompt, requestId: `resend:${task.taskId}`, ...context };
}
