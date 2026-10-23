export type FeedError = 'noToken' | 'unauthorized' | 'network' | 'notFound' | 'badManifest';

const STATUS_MESSAGES: Record<FeedError, string> = {
  noToken: '自动更新未设置',
  unauthorized: '更新令牌无效或已过期，请在更新设置中重新填写',
  network: '无法连接 GitHub，稍后自动重试',
  notFound: '还没有发布的版本',
  badManifest: '更新信息格式错误',
};
const UNAUTHORIZED_STATUSES = [401, 403];
// electron-updater 6.8.10 error codes; the source lines are cited in tests/desktop-update-policy.test.ts.
// A Map, not an object literal, so a code like "constructor" cannot match an inherited key.
const CODE_CATEGORIES = new Map<string, FeedError>([
  ['ERR_UPDATER_LATEST_VERSION_NOT_FOUND', 'notFound'],
  ['ERR_UPDATER_CHANNEL_FILE_NOT_FOUND', 'badManifest'],
  ['ERR_UPDATER_INVALID_UPDATE_INFO', 'badManifest'],
  ['ERR_UPDATER_INVALID_VERSION', 'badManifest'],
  // A file latest-mac.yml lists is not on the release (2026-10-23, the unlisted DMG).
  ['ERR_UPDATER_ASSET_NOT_FOUND', 'badManifest'],
]);
// js-yaml rejects an unparseable latest-mac.yml with this error name and no code (probe 2).
const YAML_ERROR_NAME = 'YAMLException';

// Fixed so that no URL, token or response body can ride along in the error.
const FEED_FAILURE_MESSAGE = 'update feed check failed';
const SUCCESS_MIN = 200;
const SUCCESS_MAX = 299;
const NOT_FOUND = 404;

/** A failure of the release pre-flight request, already reduced to its category and status code. */
export class FeedFailure extends Error {
  constructor(
    readonly category: FeedError,
    readonly status: number | null,
  ) {
    super(FEED_FAILURE_MESSAGE);
  }
}

/** The release request's status: null for success, ported from classify_status in feed.rs. */
export function classifyStatus(code: number): FeedError | null {
  if (code >= SUCCESS_MIN && code <= SUCCESS_MAX) return null;
  if (UNAUTHORIZED_STATUSES.includes(code)) return 'unauthorized';
  if (code === NOT_FOUND) return 'notFound';
  return 'network';
}

export function statusMessage(error: FeedError): string {
  return STATUS_MESSAGES[error];
}

/** Repeating the same failure on every scheduled check must not repeat the notification. */
export function shouldNotify(previous: FeedError | null, next: FeedError): boolean {
  return previous !== next;
}

function statusCodeOf(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return null;
  return typeof error.statusCode === 'number' ? error.statusCode : null;
}

function codeOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  return typeof error.code === 'string' ? error.code : null;
}

/** Only the category and status code leave this function: messages and URLs may carry the token. */
export function classifyUpdaterError(error: unknown): { category: FeedError; status: number | null } {
  if (error instanceof FeedFailure) return { category: error.category, status: error.status };
  const status = statusCodeOf(error);
  if (status !== null && UNAUTHORIZED_STATUSES.includes(status)) return { category: 'unauthorized', status };
  if (error instanceof Error && error.name === YAML_ERROR_NAME) return { category: 'badManifest', status };
  const code = codeOf(error);
  return { category: (code === null ? undefined : CODE_CATEGORIES.get(code)) ?? 'network', status };
}

const UPDATER_LOG_MAX = 500;
const HIDDEN = '[已隐藏]';
// Values that authenticate even when the token is not the one this client holds: bearer and token= values, and
// GitHub's token formats.
const SECRET_PATTERNS: readonly RegExp[] = [
  /(Bearer\s+)[\w.~+/=-]+/giu,
  /((?:access_)?token["']?\s*[:=]\s*["']?)[\w.~+/=-]+/giu,
  /gh[pousr]_[A-Za-z0-9]{20,}/gu,
  /github_pat_[A-Za-z0-9_]{20,}/gu,
];

/**
 * One updater warning or error for client.log, so a failed update can be diagnosed: the message on one line, with
 * the current token and any other credential masked and the length capped. electron-updater passes strings (it logs
 * `Error: ${stack}`), which name the failure but not its code; the code is added when an error object is given.
 */
export function updaterLogLine(level: 'warn' | 'error', message: unknown, secrets: readonly string[]): string {
  const code = codeOf(message);
  let text = String(message).replace(/\s+/gu, ' ').trim();
  for (const secret of secrets) {
    if (secret !== '') text = text.split(secret).join(HIDDEN);
  }
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (match, prefix?: string) =>
      typeof prefix === 'string' && prefix !== '' && match.startsWith(prefix) ? `${prefix}${HIDDEN}` : HIDDEN);
  }
  const line = `electron-updater: ${level}${code === null ? '' : ` ${code}`} ${text}`;
  return line.length > UPDATER_LOG_MAX ? `${line.slice(0, UPDATER_LOG_MAX)}…` : line;
}
