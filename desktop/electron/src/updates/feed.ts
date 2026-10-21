export type FeedError = 'noToken' | 'unauthorized' | 'network' | 'notFound' | 'badManifest';

const STATUS_MESSAGES: Record<FeedError, string> = {
  noToken: '自动更新未设置',
  unauthorized: '更新令牌无效或已过期，请在更新设置中重新填写',
  network: '无法连接 GitHub，稍后自动重试',
  notFound: '还没有发布的版本',
  badManifest: '更新信息格式错误',
};
const UNAUTHORIZED_STATUSES = [401, 403];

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

/** Only the category and status code leave this function: messages and URLs may carry the token. */
export function classifyUpdaterError(error: unknown): { category: FeedError; status: number | null } {
  const status = statusCodeOf(error);
  const unauthorized = status !== null && UNAUTHORIZED_STATUSES.includes(status);
  return { category: unauthorized ? 'unauthorized' : 'network', status };
}
