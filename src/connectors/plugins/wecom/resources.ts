import { APP_RESOURCE_LIMIT } from '../../../contracts/app-source.js';
import {
  asRecord,
  asString,
  ConnectorError,
  GRANT_CHECK_PAGES,
  type ConnectorGrantScan,
  type ConnectorProcess,
  type ConnectorResource,
  type ConnectorResourcePage,
} from '../../framework/contract.js';
import { wecomAccountResources } from './account-tools.js';
import { field, readCli, recentSessions, wecomIdentity, wecomPageLink } from './shared.js';

// The documented maximum for both disk files list and doc search.
const FILE_PAGE_SIZE = 100;
const PAGE_LIMIT_HINT = `仅列出微盘最近 ${GRANT_CHECK_PAGES} 页的文档和表格。更早的文件请用当前企业微信账号打开后粘贴链接。`;
const MISSING_HINT = '部分所选内容已不在企业微信的可用列表中。请重新选择，文档和表格可先在企业微信中打开。';
const RECENT_WINDOW_MS = 7 * 86_400_000;
// The CLI takes YYYY-MM-DD HH:mm:ss in server time even when the host has another locale and time zone.
const SERVER_TIME = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' });
// Smart pages (a1/b1) and smart sheets (s3) have separate APIs.
const DOCID = /^(?!(?:a1|b1|s3)_)[A-Za-z0-9][A-Za-z0-9_-]*$/u;
const FILES_DENIED = '请在企业微信工作台 → 智能机器人检查微盘读取或文档搜索权限，无需重新扫码。';
const SESSIONS_DENIED = '无法列出机器人的最近会话。请在企业微信工作台 → 智能机器人中申请相应权限，无需重新扫码。';

function pageId(docid: unknown): string | undefined {
  if (typeof docid !== 'string' || !DOCID.test(docid)) return undefined;
  const id = `page:${docid}`;
  return id.length <= APP_RESOURCE_LIMIT ? id : undefined;
}

function chatResource(session: Record<string, unknown>): ConnectorResource {
  const type = asString(session.chat_type) === 'group' ? '群聊' : '单聊';
  return { id: `chat:${asString(session.chat_id)}`, name: `${field(session.chat_name)}（${type}）`, private: true, url: '' };
}

/** Keep only named online docs and sheets. Share parameters and search highlights stay out of the picker. */
function pages(rows: unknown, source: 'disk' | 'search'): ConnectorResource[] {
  if (!Array.isArray(rows)) throw new ConnectorError('unavailable', '企业微信没有返回可用的资料列表，请稍后重试。');
  const items = new Map<string, ConnectorResource>();
  for (const row of rows.slice(0, FILE_PAGE_SIZE).map(asRecord)) {
    const type = source === 'disk' ? row.type : row.doc_type;
    if (type !== 'sheet' && type !== (source === 'disk' ? 'word' : 'doc')) continue;
    const kind = type === 'sheet' ? 'sheet' : 'doc';
    const title = source === 'disk' ? row.file_name : row.doc_name;
    if (typeof title !== 'string' || !title.trim()) continue;
    const id = pageId(row.docid);
    if (!id) continue;
    const url = `https://doc.weixin.qq.com/${kind}/${row.docid}`;
    const href = source === 'disk' ? row.doc_url : row.url;
    if (href !== undefined && href !== '' && wecomPageLink(href)?.url !== url) continue;
    const name = `${kind === 'sheet' ? '表格' : '文档'} · ${field(title.trim())}`;
    if (!items.has(id)) items.set(id, { id, name, private: true, url });
  }
  return [...items.values()];
}

/** Browsing starts fresh. A save walks the same list in order and can resume at the previous page's cursor. */
async function diskPages(program: ConnectorProcess, page: number, scan?: ConnectorGrantScan): Promise<ConnectorResourcePage> {
  let cursor = scan?.cursor ?? '';
  let data: Record<string, unknown> = {};
  for (let current = cursor ? page : 1; current <= page; current++) {
    data = await readCli(program, ['disk', 'files', 'list'], { limit: FILE_PAGE_SIZE, ...(cursor ? { cursor } : {}) });
    cursor = data.has_more === true ? asString(data.next_cursor) : '';
    if (current < page && !cursor) return { items: [], hasMore: false };
  }
  const items = pages(data.files, 'disk');
  if (cursor && page === GRANT_CHECK_PAGES) return { items, hasMore: false, warnings: [PAGE_LIMIT_HINT] };
  if (scan) scan.cursor = cursor;
  return { items, hasMore: Boolean(cursor) };
}

/** wecomcli-doc-manage documents visitor_userids + opened_after for recently opened pages, separate from disk access. */
async function recentPages(program: ConnectorProcess, page: number, scan?: ConnectorGrantScan): Promise<ConnectorResourcePage> {
  try {
    return await diskPages(program, page, scan);
  } catch (error) {
    if (!(error instanceof ConnectorError) || error.kind !== 'forbidden' || page !== 1) throw error;
  }
  const { userid } = await wecomIdentity(program);
  const data = await readCli(program, ['doc', 'search'], {
    keywords: [], search_scope: 'title', doc_types: ['doc', 'sheet'], visitor_userids: [userid],
    opened_after: SERVER_TIME.format(Date.now() - RECENT_WINDOW_MS), sort_by: 'best_match', limit: FILE_PAGE_SIZE,
  }).catch(error => {
    // A CLI without this search method must not make unrelated resources inaccessible.
    if (!(error instanceof ConnectorError)) throw error;
    if (error.kind === 'forbidden') throw new ConnectorError('forbidden', FILES_DENIED);
    if (error.kind === 'invalid') {
      throw new ConnectorError('forbidden', '未获微盘权限，文档搜索也未能完成。请检查企业微信连接组件版本和业务权限。');
    }
    throw error;
  });
  const warning = `未获微盘权限。已通过文档搜索查找近 7 天打开的文档和表格，最多显示 ${FILE_PAGE_SIZE} 项。`;
  return { items: pages(data.docs, 'search'), hasMore: false, warnings: [warning] };
}

export async function listWecomResources(
  program: ConnectorProcess, page: number, scan?: ConnectorGrantScan,
): Promise<ConnectorResourcePage> {
  if (page > GRANT_CHECK_PAGES) return { items: [], hasMore: false, warnings: [PAGE_LIMIT_HINT] };
  if (scan) scan.listOnlyReason = MISSING_HINT;
  const files = await recentPages(program, page, scan).catch(error => {
    if (!(error instanceof ConnectorError) || error.kind !== 'forbidden') throw error;
    return { items: [], hasMore: false, warnings: [`无法列出最近的文档和表格。${error.message}`] };
  });
  if (page > 1) return files;
  const warnings = files.warnings ?? [];
  const sessions = await recentSessions(program).catch(error => {
    if (!(error instanceof ConnectorError) || error.kind !== 'forbidden') throw error;
    warnings.push(SESSIONS_DENIED);
    return [];
  });
  const chats = sessions.filter(session => asString(session.chat_id)).map(chatResource);
  const mailbox = { id: 'mailbox:me', name: '我的企业微信邮箱', private: true, url: '' };
  const items = [...chats, mailbox, ...wecomAccountResources, ...files.items];
  return { items, hasMore: files.hasMore, ...(warnings.length ? { warnings } : {}) };
}

/** Only look up recent metadata. The CLI's doc contents get would also fetch the body before a grant. */
export async function checkWecomPage(program: ConnectorProcess, input: string): Promise<ConnectorResource> {
  const link = wecomPageLink(input);
  const docid = link?.docid ?? input.replace(/^page:/u, '');
  const id = pageId(docid);
  if (!id) {
    throw new ConnectorError('invalid', '请粘贴企业微信在线文档或在线表格的链接或 ID。暂不支持智能文档、智能表格和微盘分享链接。');
  }
  const { items } = await recentPages(program, 1);
  const found = items.find(item => item.id === id);
  if (!found || (link && found.url !== link.url)) {
    const hint = `最近打开的资料中未找到匹配项（最多检查 ${FILE_PAGE_SIZE} 项）。请用当前企业微信账号打开后再复制链接重试。`;
    throw new ConnectorError('not_found', hint);
  }
  return found;
}
