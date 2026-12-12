import { Type } from '@earendil-works/pi-ai';
import { FEISHU_CHAT_ID as CHAT_ID } from '../../../contracts/work-link.js';
import { asNumber, asRecord, ConnectorError, type ConnectorErrorKind, type ConnectorHttp } from '../../framework/contract.js';
import { connectorFailure } from '../../framework/http.js';

// Feishu and Lark report most failures as a non-zero `code` in the body, usually with HTTP 400; these are the codes
// with a clear meaning. Anything else falls back to the HTTP status.
const CODE_KINDS: Readonly<Record<number, ConnectorErrorKind>> = {
  99991661: 'needs_reauth',
  99991663: 'needs_reauth',
  99991664: 'needs_reauth',
  99991665: 'needs_reauth',
  10005: 'needs_reauth',
  10014: 'needs_reauth',
  10015: 'needs_reauth',
  99991672: 'forbidden',
  131006: 'forbidden',
  1770032: 'forbidden',
  230002: 'forbidden',
  230027: 'forbidden',
  230035: 'forbidden',
  232011: 'forbidden',
  99991400: 'rate_limited',
  230020: 'rate_limited',
  131001: 'unavailable',
  131007: 'unavailable',
  131005: 'not_found',
  1770002: 'not_found',
  1770003: 'not_found',
  232009: 'not_found',
  // "Already being sent" under the same uuid: an earlier attempt may still land, so the outcome is open.
  230049: 'uncertain',
};

const NOT_IN_CHAT = '机器人不在这个群里，或这个群已解散：请先把应用的机器人拉进群';
const CODE_MESSAGES: Readonly<Record<number, string>> = {
  230002: NOT_IN_CHAT,
  230027: '请检查 im:message:readonly 和 im:message.group_msg 权限。外部群也可能限制读取。',
  232011: NOT_IN_CHAT,
  232009: NOT_IN_CHAT,
  99991672: '应用缺少这项权限，请在对应的开发者后台开通权限并发布新版本',
  1770032: '应用没有这篇文档的访问权限，请在文档右上角“…→ 更多 → 添加文档应用”里加入本应用',
};

function codeOf(body: unknown): number | undefined {
  return asNumber(asRecord(body).code);
}

/** The manifest's errorKind: classifies a failed (non-2xx) reply by its body code. */
export function feishuErrorKind(_status: number, body: unknown): ConnectorErrorKind | undefined {
  const code = codeOf(body);
  return code === undefined ? undefined : CODE_KINDS[code];
}

/**
 * Unwraps Feishu's `{ code, msg, data }` envelope of a 2xx reply (errorKind never sees those); a non-zero code
 * becomes a readable ConnectorError.
 */
export function feishuBody(body: unknown): Record<string, unknown> {
  const envelope = asRecord(body);
  const code = codeOf(envelope);
  if (code === 0) return envelope;
  // msg is Feishu's own text and may echo request values, so it is never passed on.
  const kind = (code === undefined ? undefined : CODE_KINDS[code]) ?? 'invalid';
  const message = code === undefined ? undefined : CODE_MESSAGES[code];
  throw message ? new ConnectorError(kind, message) : connectorFailure(kind);
}

export function feishuData(body: unknown): Record<string, unknown> {
  return asRecord(feishuBody(body).data);
}

const DOCUMENT_ID = /^[A-Za-z0-9]{27}$/u;

export const CHAT_PREFIX = 'chat:';
export const PAGE_PREFIX = 'page:';

/** Whether `id` is a well-formed `chat:oc_…` or `page:<docx id>` resource, checked before any request. */
export function isResourceId(id: string): boolean {
  if (id.startsWith(CHAT_PREFIX)) return CHAT_ID.test(id.slice(CHAT_PREFIX.length));
  return id.startsWith(PAGE_PREFIX) && DOCUMENT_ID.test(id.slice(PAGE_PREFIX.length));
}

/** The Feishu chat id inside a granted `chat:oc_…` resource. */
export function chatId(resource: string): string {
  const id = resource.slice(CHAT_PREFIX.length);
  if (!resource.startsWith(CHAT_PREFIX) || !CHAT_ID.test(id)) throw new ConnectorError('invalid', '群的格式应为 chat:oc_…');
  return id;
}

/** The docx document id inside a granted `page:…` resource. */
function documentId(resource: string): string {
  const id = resource.slice(PAGE_PREFIX.length);
  if (!resource.startsWith(PAGE_PREFIX) || !DOCUMENT_ID.test(id)) {
    throw new ConnectorError('invalid', '文档的格式应为 page: 加 27 位新版文档 id');
  }
  return id;
}

/** Both grants and subsequent reads stay bound to the original docx, even if a wiki link later moves. */
export async function documentMetadata(http: ConnectorHttp, resource: string) {
  const token = documentId(resource);
  const path = `/docx/v1/documents/${encodeURIComponent(token)}`;
  const document = asRecord(feishuData(await http.getJson(path)).document);
  if (document.document_id !== token) throw new ConnectorError('not_found', '无法核对原文档，请重新复制新版文档链接');
  return { path, token, document };
}

export const CHAT_PARAMETER = Type.String({ description: '已授权的飞书或 Lark 群，格式 chat:oc_…，取自已连接应用的授权列表' });
export const PAGE_PARAMETER = Type.String({ description: '已授权的飞书或 Lark 新版文档，格式 page:<27 位文档 id>，取自授权列表' });
