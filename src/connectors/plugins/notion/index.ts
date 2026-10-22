import { asArray, asRecord, asString, type ConnectorPlugin, type ConnectorResource } from '../../framework/contract.js';
import { notionReadTools } from './read-tools.js';
import { NOTION_PAGE_SIZE, titleOf } from './shared.js';
import { notionWriteTools } from './write-tools.js';

/** Every request names the API version it was written against; 2026-03-11 renamed archived to in_trash. */
export const NOTION_VERSION = '2026-03-11';

const SCOPES_HINT = [
  '在 Notion 的“集成”页面新建一个内部集成（Internal），能力里勾选 Read content 和 Insert content，用户信息选不需要；',
  '复制它的 Internal Integration Secret 填到这里。',
  '然后在 Notion 里打开要给 Dailybot 用的页面，点右上角 ··· → 连接（Connections），把这个集成加进去；',
  '只有加过连接的页面和它下面的子页面能被读取或写入。',
].join('');

function pageResource(value: unknown): ConnectorResource {
  const page = asRecord(value);
  return { id: asString(page.id), name: titleOf(page) || '未命名页面', private: true, url: asString(page.url) };
}

export const notionPlugin: ConnectorPlugin = {
  manifest: {
    id: 'notion',
    name: 'Notion',
    description: '读取已授权页面及其子页面、数据库；经你确认后在页面下新建子页面或追加文字。',
    version: 1,
    apiBase: 'https://api.notion.com/v1',
    headers: { 'Notion-Version': NOTION_VERSION },
    queryPaths: ['/search', '/data_sources/*/query'],
    auth: {
      kind: 'token',
      fields: [{ key: 'token', label: '内部集成密钥', placeholder: 'ntn_…', sensitive: true, required: true }],
      tokenField: 'token',
      placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      tokenUrl: 'https://www.notion.so/profile/integrations',
      scopesHint: SCOPES_HINT,
    },
    resource: { kind: 'page', label: '页面' },
  },
  async verify(http) {
    const me = asRecord(await http.getJson('/users/me'));
    const name = asString(me.name);
    const avatarUrl = asString(me.avatar_url);
    return {
      login: asString(asRecord(me.bot).workspace_name) || name || asString(me.id),
      ...(name ? { name } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
    };
  },
  // Search only pages forward by cursor, so page N costs N requests; most workspaces share well under 100 pages.
  async listResources(http, page) {
    let cursor: string | undefined;
    for (let current = 1; ; current += 1) {
      const body = { filter: { property: 'object', value: 'page' }, page_size: NOTION_PAGE_SIZE, start_cursor: cursor };
      const reply = asRecord(await http.postJson('/search', body));
      const next = reply.has_more === true ? asString(reply.next_cursor) : '';
      if (current === page) return { items: asArray(reply.results).map(pageResource), hasMore: next !== '' };
      if (!next) return { items: [], hasMore: false };
      cursor = next;
    }
  },
  readTools: notionReadTools,
  writeTools: notionWriteTools,
};
