/** The free-model gateway's whole error vocabulary, sent in `x-dailybot-free-error`; any other value is not the gateway's. */
export const FREE_ERROR_TYPES = [
  'invalid_token',
  'device_revoked',
  'invite_invalid',
  'user_quota_exhausted',
  'concurrency_limited',
  'service_paused',
  'global_quota_exhausted',
  'upstream_error',
] as const;
export type FreeErrorType = typeof FREE_ERROR_TYPES[number];

export function isFreeErrorType(value: string): value is FreeErrorType {
  return (FREE_ERROR_TYPES as readonly string[]).includes(value);
}
