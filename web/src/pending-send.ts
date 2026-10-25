/** A lost send older than this is no longer settled: a later message with the same words is the user's new one. */
export const PENDING_SEND_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Whether a stored send is still recent enough to be looked up or reused; one saved without a time never is. */
export const pendingFresh = (savedAt: number | undefined, now: number) =>
  savedAt !== undefined && now - savedAt < PENDING_SEND_MAX_AGE_MS;

/** Whether a value read back from storage is an object whose fields can be checked one by one. */
export const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
