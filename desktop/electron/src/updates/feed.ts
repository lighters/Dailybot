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
]);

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
  const status = statusCodeOf(error);
  if (status !== null && UNAUTHORIZED_STATUSES.includes(status)) return { category: 'unauthorized', status };
  const code = codeOf(error);
  return { category: (code === null ? undefined : CODE_CATEGORIES.get(code)) ?? 'network', status };
}
