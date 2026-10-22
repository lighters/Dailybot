import { Type } from '@earendil-works/pi-ai';
import {
  asArray,
  asRecord,
  asString,
  ConnectorError,
  type ConnectorHttp,
} from '../../framework/contract.js';

const NOTION_WEB = 'https://www.notion.so';
const ID_PATTERN = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/iu;
/** Notion's largest page; GET takes it in the query, POST in the body. */
export const NOTION_PAGE_SIZE = 100;
/** How many parents up a page, block or database may sit below the granted page. */
const ANCESTOR_DEPTH = 6;
export const NOT_UNDER_GRANT = '这个页面或数据库不在已授权的页面之下，请让用户在助手详情里授权它所在的页面';

/** A dashed UUID; an id without dashes is shorter. */
export const NOTION_ID_CHARACTERS = 36;
/** Search matches titles, so a longer query only wastes the request. */
export const NOTION_QUERY_CHARACTERS = 200;

export const PAGE_PARAMETER = Type.String({
  maxLength: NOTION_ID_CHARACTERS,
  description: '已授权页面的 id，与授权列表里的写法一致（带连字符的 UUID）',
});

/** A Notion id as the dashed lower-case UUID the API returns; rejected before any request otherwise. */
export function notionId(value: string): string {
  if (!ID_PATTERN.test(value)) throw new ConnectorError('invalid', 'Notion 页面或数据库 id 应为 32 位十六进制 UUID');
  const hex = value.replaceAll('-', '').toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isNotionId(value: string): boolean {
  return ID_PATTERN.test(value);
}

/** Ids from the API are compared after normalising, since links carry them without dashes. */
function sameId(left: string, right: string): boolean {
  return ID_PATTERN.test(left) && ID_PATTERN.test(right) && notionId(left) === notionId(right);
}

export function webUrl(id: string, anchor?: string): string {
  const page = `${NOTION_WEB}/${id.replaceAll('-', '')}`;
  return anchor ? `${page}#${anchor.replaceAll('-', '')}` : page;
}

export function plainText(richText: unknown): string {
  return asArray(richText).map(part => asString(asRecord(part).plain_text) || asString(asRecord(asRecord(part).text).content))
    .join('');
}

/** A page's title lives in its one `title` property; a database or data source has a top-level title. */
export function titleOf(value: unknown): string {
  const record = asRecord(value);
  if (Array.isArray(record.title)) return plainText(record.title);
  const property = Object.values(asRecord(record.properties)).find(entry => asRecord(entry).type === 'title');
  return plainText(asRecord(property).title);
}

/** The read path for each parent type; a workspace parent ends the walk. */
const PARENT_PATHS: Readonly<Record<string, string>> = {
  page_id: '/pages',
  block_id: '/blocks',
  database_id: '/databases',
  data_source_id: '/data_sources',
};

/**
 * Sharing a page with the integration shares everything below it, so a Bot granted one page may read its sub pages
 * and databases too. Walks `parent` links up to the granted root; `verdicts` remembers checked ids for one call.
 * A parent the token cannot see lies above anything shared, so it ends the walk as outside.
 */
export async function withinGrantedPage(
  http: ConnectorHttp,
  parent: unknown,
  root: string,
  verdicts: Map<string, boolean> = new Map()
): Promise<boolean> {
  const visited: string[] = [];
  let current = asRecord(parent);
  let verdict = false;
  for (let depth = 0; depth < ANCESTOR_DEPTH; depth += 1) {
    const type = asString(current.type);
    const id = asString(current[type]);
    const path = PARENT_PATHS[type];
    if (!path || !ID_PATTERN.test(id)) break;
    if (sameId(id, root)) {
      verdict = true;
      break;
    }
    const known = verdicts.get(notionId(id));
    if (known !== undefined) {
      verdict = known;
      break;
    }
    visited.push(notionId(id));
    try {
      current = asRecord(asRecord(await http.getJson(`${path}/${notionId(id)}`)).parent);
    } catch (error) {
      if (error instanceof ConnectorError && error.kind === 'not_found') break;
      throw error;
    }
  }
  for (const id of visited) verdicts.set(id, verdict);
  return verdict;
}

export async function assertWithinGrantedPage(http: ConnectorHttp, parent: unknown, root: string): Promise<void> {
  if (!(await withinGrantedPage(http, parent, root))) throw new ConnectorError('forbidden', NOT_UNDER_GRANT);
}

/** One page of a block's children. */
export async function blockChildren(http: ConnectorHttp, id: string, cursor?: string) {
  const reply = asRecord(await http.getJson(`/blocks/${notionId(id)}/children`, { page_size: NOTION_PAGE_SIZE, start_cursor: cursor }));
  const next = asString(reply.next_cursor);
  return { results: asArray(reply.results), next: reply.has_more === true && next ? next : undefined };
}
