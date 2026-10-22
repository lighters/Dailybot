import { Type } from '@earendil-works/pi-ai';
import { asNumber, asRecord, ConnectorError, type ConnectorErrorKind } from '../../framework/contract.js';
import { connectorFailure } from '../../framework/http.js';

// open.feishu.cn reports most failures as a non-zero `code` in the body; these are the ones with a clear meaning.
const CODE_KINDS: Readonly<Record<number, ConnectorErrorKind>> = {
  99991661: 'needs_reauth',
  99991663: 'needs_reauth',
  99991664: 'needs_reauth',
  99991672: 'forbidden',
  99991400: 'rate_limited',
  230020: 'rate_limited',
  1770032: 'forbidden',
  1770002: 'not_found',
  1770003: 'not_found',
};

const NOT_IN_CHAT = '机器人不在这个群里，或这个群已解散：请先把应用的机器人拉进群';
const CODE_MESSAGES: Readonly<Record<number, string>> = {
  230002: NOT_IN_CHAT,
  232011: NOT_IN_CHAT,
  232009: NOT_IN_CHAT,
  99991672: '飞书拒绝了：应用缺少这项权限，请在飞书开发者后台开通对应权限并发布新版本',
  1770032: '飞书拒绝了：应用没有这篇文档的访问权限，请在文档右上角“…→ 更多 → 添加文档应用”里加入本应用',
};

/** Unwraps Feishu's `{ code, msg, data }` envelope; a non-zero code becomes a readable ConnectorError. */
export function feishuBody(body: unknown): Record<string, unknown> {
  const envelope = asRecord(body);
  const code = asNumber(envelope.code);
  if (code === 0) return envelope;
  // msg is Feishu's own text and may echo request values, so it is never passed on.
  const message = code === undefined ? undefined : CODE_MESSAGES[code];
  if (message) throw new ConnectorError('forbidden', message);
  throw connectorFailure((code === undefined ? undefined : CODE_KINDS[code]) ?? 'invalid');
}

export function feishuData(body: unknown): Record<string, unknown> {
  return asRecord(feishuBody(body).data);
}

const CHAT_ID = /^oc_[A-Za-z0-9]+$/u;
const DOCUMENT_ID = /^[A-Za-z0-9]{27}$/u;

export const CHAT_PREFIX = 'chat:';
export const PAGE_PREFIX = 'page:';

/** The Feishu chat id inside a granted `chat:oc_…` resource. */
export function chatId(resource: string): string {
  const id = resource.slice(CHAT_PREFIX.length);
  if (!resource.startsWith(CHAT_PREFIX) || !CHAT_ID.test(id)) throw new ConnectorError('invalid', '群的格式应为 chat:oc_…');
  return id;
}

/** The docx document id inside a granted `page:…` resource. */
export function documentId(resource: string): string {
  const id = resource.slice(PAGE_PREFIX.length);
  if (!resource.startsWith(PAGE_PREFIX) || !DOCUMENT_ID.test(id)) {
    throw new ConnectorError('invalid', '文档的格式应为 page: 加 27 位新版文档 id');
  }
  return id;
}

export const CHAT_PARAMETER = Type.String({ description: '已授权的飞书群，格式 chat:oc_…，取自已连接应用的授权列表' });
export const PAGE_PARAMETER = Type.String({ description: '已授权的飞书新版文档，格式 page:<27 位文档 id>，取自授权列表' });
