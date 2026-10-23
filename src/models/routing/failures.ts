import type { FreeErrorType } from '../../contracts/free-errors.js';

export type FallbackReason = 'auth' | 'network' | 'rate_limit' | 'server_error'
  | 'model_unavailable' | 'unsupported_feature' | 'context_overflow' | 'free_quota';

export interface FailureSignal {
  status?: number;
  modelsErrorCode?: string;
  transportCode?: string;
  message?: string;
  /** The free-model gateway's `x-dailybot-free-error` value. */
  freeError?: FreeErrorType;
}

const FREE_ERROR_REASONS: ReadonlyMap<FreeErrorType, FallbackReason> = new Map([
  ['user_quota_exhausted', 'free_quota'],
  ['service_paused', 'free_quota'],
  ['global_quota_exhausted', 'free_quota'],
  ['concurrency_limited', 'rate_limit'],
  ['invalid_token', 'auth'],
  ['device_revoked', 'auth'],
]);
const AUTH_MODELS_ERROR_CODES = new Set(['oauth', 'auth']);
const AUTH_STATUSES = new Set([401, 403]);
const CONNECTION_ERROR_MESSAGE = 'Connection error.';
const RATE_LIMIT_STATUS = 429;
const SERVER_ERROR_MIN_STATUS = 500;
const SERVER_ERROR_MAX_STATUS = 599;
const MODEL_UNAVAILABLE_STATUS = 404;
const BAD_REQUEST_STATUS = 400;
// Providers refuse a model they will not serve (e.g. outside a subscription plan) with a plain 400.
const REFUSED_MODEL_PATTERN =
  /\bmodel\b.*\b(?:not supported|unsupported|unknown|not found|does not exist|not available)\b|\b(?:unsupported|unknown) model\b/i;
const TOOL_SUPPORT_PATTERN = /tool|function call/i;
const SUPPORT_PATTERN = /support/i;
const CONTEXT_OVERFLOW_PATTERN = /context (length|window)|too many tokens|maximum context/i;

// Order matters: the first matching rule wins.
export function classifyFailure(signal: FailureSignal): FallbackReason | undefined {
  const { status, modelsErrorCode, transportCode, message, freeError } = signal;
  // The gateway names its own refusals, so they outrank the status they travel with.
  const freeReason = freeError === undefined ? undefined : FREE_ERROR_REASONS.get(freeError);
  if (freeReason) return freeReason;
  // An auth error caused by the network says nothing about the credential, so it must not force reauth.
  if (modelsErrorCode !== undefined && AUTH_MODELS_ERROR_CODES.has(modelsErrorCode)) return transportCode ? 'network' : 'auth';
  if (status !== undefined && AUTH_STATUSES.has(status)) return 'auth';
  if (transportCode || message === CONNECTION_ERROR_MESSAGE) return 'network';
  if (status === RATE_LIMIT_STATUS) return 'rate_limit';
  if (status !== undefined && status >= SERVER_ERROR_MIN_STATUS && status <= SERVER_ERROR_MAX_STATUS) {
    return 'server_error';
  }
  if (status === MODEL_UNAVAILABLE_STATUS) return 'model_unavailable';
  if (status === BAD_REQUEST_STATUS && message !== undefined && REFUSED_MODEL_PATTERN.test(message)) {
    return 'model_unavailable';
  }
  if (message !== undefined && TOOL_SUPPORT_PATTERN.test(message) && SUPPORT_PATTERN.test(message)) {
    return 'unsupported_feature';
  }
  if (message !== undefined && CONTEXT_OVERFLOW_PATTERN.test(message)) return 'context_overflow';
  return undefined;
}
