import { Type } from '@earendil-works/pi-ai';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  clip,
  CONNECTOR_BODY_CHARACTERS,
  CONNECTOR_LIST_LIMIT,
  ConnectorError,
  type ConnectorReadTool,
} from '../../framework/contract.js';
import {
  assertWithinGrantedPage,
  blockChildren,
  isNotionId,
  NOT_UNDER_GRANT,
  NOTION_ID_CHARACTERS,
  NOTION_QUERY_CHARACTERS,
  notionId,
  PAGE_PARAMETER,
  plainText,
  titleOf,
  withinGrantedPage,
} from './shared.js';

const DEFAULT_LIST_LIMIT = 10;
/** Pages of 100 blocks a read walks before it stops and says the page was cut. */
const READ_PAGES = 5;
/** Search results checked against the granted page per call; each may cost a few parent reads. */
const SEARCH_CHECKED = 50;
const VALUE_CHARACTERS = 200;

const LIMIT = Type.Optional(
  Type.Integer({ minimum: 1, maximum: CONNECTOR_LIST_LIMIT, description: `最多返回几条，默认 ${DEFAULT_LIST_LIMIT}` })
);

function bounded(value: number | undefined): number {
  return Math.min(Math.max(1, Math.trunc(value ?? DEFAULT_LIST_LIMIT)), CONNECTOR_LIST_LIMIT);
}

const searchParameters = Type.Object({
  page: PAGE_PARAMETER,
  query: Type.Optional(Type.String({ maxLength: NOTION_QUERY_CHARACTERS, description: '按标题匹配的文字；省略时列出最近编辑的条目' })),
  limit: LIMIT,
});

const search: ConnectorReadTool<typeof searchParameters> = {
  name: 'notion_search',
  label: '搜索 Notion',
  description: '在已授权页面及其子页面里按标题搜索页面和数据库，返回 id、标题、类型和链接；授权范围外的结果不返回。',
  effect: 'read',
  parameters: searchParameters,
  async execute(args, { http, repo }) {
    const root = notionId(repo);
    const limit = bounded(args.limit);
    const body: Record<string, unknown> = {
      page_size: SEARCH_CHECKED,
      sort: { timestamp: 'last_edited_time', direction: 'descending' },
    };
    if (args.query) body.query = args.query;
    const reply = asRecord(await http.postJson('/search', body));
    const results = asArray(reply.results);
    const verdicts = new Map<string, boolean>();
    const items = [];
    let dropped = false;
    let checked = 0;
    for (const value of results) {
      if (items.length >= limit) break;
      checked += 1;
      const result = asRecord(value);
      const source = asString(result.object) === 'data_source';
      const parent = asRecord(result.parent);
      // A data source is shown as its database: that is the id the query tool and the page text use.
      const raw = source ? asString(parent.database_id) : asString(result.id);
      if (!isNotionId(raw)) {
        dropped = true;
        continue;
      }
      const id = notionId(raw);
      const inside = !source && id === root ? true : await withinGrantedPage(http, parent, root, verdicts);
      // Remembered so this page's own sub pages further down the results cost no parent read.
      if (!source) verdicts.set(id, inside);
      if (!inside) {
        dropped = true;
        continue;
      }
      items.push({
        kind: source ? 'database' : 'page',
        id,
        title: titleOf(result),
        url: asString(result.url),
        lastEditedAt: asString(result.last_edited_time),
      });
    }
    // Results left out, or not checked before the limit was reached, mean the list is not all the search matched.
    const truncated = reply.has_more === true || dropped || checked < results.length;
    return { items, urls: items.map(item => item.url), truncated };
  },
};

/** One block as a line of text; nested content is not expanded. */
function blockLine(value: unknown): string {
  const entry = asRecord(value);
  const type = asString(entry.type);
  const content = asRecord(entry[type]);
  const text = plainText(content.rich_text);
  switch (type) {
    case 'paragraph':
    case 'callout':
    case 'toggle':
      return text;
    case 'heading_1':
      return `# ${text}`;
    case 'heading_2':
      return `## ${text}`;
    case 'heading_3':
      return `### ${text}`;
    case 'bulleted_list_item':
      return `- ${text}`;
    case 'numbered_list_item':
      return `1. ${text}`;
    case 'to_do':
      return `${content.checked === true ? '[x]' : '[ ]'} ${text}`;
    case 'quote':
      return `> ${text}`;
    case 'code':
      return `\`\`\`\n${text}\n\`\`\``;
    case 'child_page':
      return `[子页面] ${asString(content.title)}`;
    case 'child_database':
      return `[数据库] ${asString(content.title)}`;
    case 'divider':
      return '---';
    default:
      return text || `[${type}]`;
  }
}

const readPageParameters = Type.Object({
  page: PAGE_PARAMETER,
  subpage: Type.Optional(Type.String({ maxLength: NOTION_ID_CHARACTERS, description: '要读的子页面 id（在已授权页面之下）；省略时读已授权页面本身' })),
});

const readPage: ConnectorReadTool<typeof readPageParameters> = {
  name: 'notion_read_page',
  label: '读取 Notion 页面',
  description: '把已授权页面或它下面的子页面读成纯文本，并列出其中的子页面和数据库 id；过长的内容会被截断。',
  effect: 'read',
  parameters: readPageParameters,
  async execute(args, { http, repo }) {
    const root = notionId(repo);
    const target = args.subpage ? notionId(args.subpage) : root;
    const page = asRecord(await http.getJson(`/pages/${target}`));
    // Checked, then read: a page moved out in between is read once more. Notion offers no conditional read, and the
    // window is one request long; the same holds for the database check below.
    if (target !== root) await assertWithinGrantedPage(http, page.parent, root);
    const lines: string[] = [];
    const children: { kind: string; id: string; title: string }[] = [];
    let cursor: string | undefined;
    let length = 0;
    for (let round = 0; round < READ_PAGES && length <= CONNECTOR_BODY_CHARACTERS; round += 1) {
      const batch = await blockChildren(http, target, cursor);
      for (const value of batch.results) {
        const line = blockLine(value);
        lines.push(line);
        length += line.length + 1;
        const entry = asRecord(value);
        const type = asString(entry.type);
        if (type === 'child_page' || type === 'child_database') {
          children.push({ kind: type === 'child_page' ? 'page' : 'database', id: asString(entry.id),
            title: asString(asRecord(entry[type]).title) });
        }
      }
      cursor = batch.next;
      if (!cursor) break;
    }
    const [text, cut] = clip(lines.join('\n'));
    const item = {
      id: target,
      title: titleOf(page),
      url: asString(page.url),
      text,
      children: children.slice(0, CONNECTOR_LIST_LIMIT),
    };
    return { items: [item], urls: [item.url], truncated: cut || cursor !== undefined || children.length > CONNECTOR_LIST_LIMIT };
  },
};

/** A property value as short text; types without a readable value are left out. */
function propertyText(value: unknown): string | undefined {
  const property = asRecord(value);
  const type = asString(property.type);
  const content = property[type];
  const names = (list: unknown) => asArray(list).map(entry => asString(asRecord(entry).name)).filter(Boolean).join('、');
  switch (type) {
    case 'title':
    case 'rich_text':
      return plainText(content);
    case 'number':
      return asNumber(content) === undefined ? '' : String(content);
    case 'select':
    case 'status':
      return asString(asRecord(content).name);
    case 'multi_select':
    case 'people':
      return names(content);
    case 'date': {
      const date = asRecord(content);
      const end = asString(date.end);
      return end ? `${asString(date.start)} – ${end}` : asString(date.start);
    }
    case 'checkbox':
      return content === true ? '是' : '否';
    case 'url':
    case 'email':
    case 'phone_number':
    case 'created_time':
    case 'last_edited_time':
      return asString(content);
    case 'relation':
      return `${asArray(content).length} 个关联`;
    case 'formula': {
      const formula = asRecord(content);
      return asString(formula[asString(formula.type)]);
    }
    default:
      return undefined;
  }
}

const queryParameters = Type.Object({
  page: PAGE_PARAMETER,
  database: Type.String({ maxLength: NOTION_ID_CHARACTERS, description: '数据库 id：已授权页面里的数据库，可从读取页面或搜索的结果里取得' }),
  limit: LIMIT,
});

const queryDatabase: ConnectorReadTool<typeof queryParameters> = {
  name: 'notion_query_database',
  label: '查询 Notion 数据库',
  description: '读取已授权页面下一个数据库最近编辑的条目，返回每条的标题、链接和各属性的文字值。',
  effect: 'read',
  parameters: queryParameters,
  async execute(args, { http, repo }) {
    const root = notionId(repo);
    const databaseId = notionId(args.database);
    const database = asRecord(await http.getJson(`/databases/${databaseId}`));
    await assertWithinGrantedPage(http, database.parent, root);
    const sources = asArray(database.data_sources);
    const source = asString(asRecord(sources[0]).id);
    if (!source) return { items: [], urls: [], truncated: false };
    // The listing alone is not trusted: the data source itself must say it belongs to the database just checked.
    const owner = asString(asRecord(asRecord(await http.getJson(`/data_sources/${notionId(source)}`)).parent).database_id);
    if (!isNotionId(owner) || notionId(owner) !== databaseId) throw new ConnectorError('forbidden', NOT_UNDER_GRANT);
    const limit = bounded(args.limit);
    const body = { page_size: limit, sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }] };
    const reply = asRecord(await http.postJson(`/data_sources/${notionId(source)}/query`, body));
    let truncated = reply.has_more === true || sources.length > 1;
    const items = asArray(reply.results).slice(0, limit).map(value => {
      const row = asRecord(value);
      const properties: Record<string, string> = {};
      for (const [name, property] of Object.entries(asRecord(row.properties))) {
        const textValue = propertyText(property);
        if (textValue === undefined) continue;
        const [shown, cut] = clip(textValue, VALUE_CHARACTERS);
        truncated ||= cut;
        properties[name] = shown;
      }
      return { id: asString(row.id), title: titleOf(row), url: asString(row.url), properties };
    });
    return { items, urls: items.map(item => item.url), truncated };
  },
};

export const notionReadTools: readonly ConnectorReadTool[] = [search, readPage, queryDatabase];
