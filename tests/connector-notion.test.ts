import { describe, expect, it } from 'vitest';
import {
  ConnectorError,
  CONNECTOR_BODY_CHARACTERS,
  markerComment,
  type ConnectorWriteHttp,
} from '../src/connectors/framework/contract.js';
import { createConnectorHttp, type ConnectorFetch } from '../src/connectors/framework/http.js';
import { NOTION_VERSION, notionPlugin } from '../src/connectors/plugins/notion/index.js';
import { NOTION_ID_CHARACTERS, NOTION_QUERY_CHARACTERS } from '../src/connectors/plugins/notion/shared.js';

const ROOT = '11111111-1111-4111-8111-111111111111';
const CHILD = '22222222-2222-4222-8222-222222222222';
const GRANDCHILD = '33333333-3333-4333-8333-333333333333';
const OUTSIDE = '44444444-4444-4444-8444-444444444444';
const DATABASE = '55555555-5555-4555-8555-555555555555';
const DATA_SOURCE = '66666666-6666-4666-8666-666666666666';
const NEW_PAGE = '77777777-7777-4777-8777-777777777777';
const MARKER = 'dailybot:action-42';
const SINCE = '2026-10-22T10:00:00.000Z';

type Call = { method: string; path: string; query: URLSearchParams; body: unknown; headers: Headers };
type Reply = { status?: number; body: unknown };

/** Exercises the real framework client: routes answer by method and path, everything else is a Notion 404. */
function notion(routes: Record<string, Reply | ((call: Call) => Reply)>): { http: ConnectorWriteHttp; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: ConnectorFetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const call = { method, path: url.pathname, query: url.searchParams, body, headers: new Headers(init?.headers) };
    calls.push(call);
    const route = routes[`${method} ${url.pathname}`];
    const missing = { status: 404, body: { object: 'error', code: 'object_not_found' } };
    const reply = typeof route === 'function' ? route(call) : route ?? missing;
    return new Response(JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { http: createConnectorHttp(notionPlugin.manifest, 'ntn_test', fetcher), calls };
}

function tool(name: string) {
  const found = [...notionPlugin.readTools, ...notionPlugin.writeTools].find(candidate => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

function readTool(name: string) {
  const found = notionPlugin.readTools.find(candidate => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

function writeTool(name: string) {
  const found = notionPlugin.writeTools.find(candidate => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

async function failure(promise: Promise<unknown>): Promise<ConnectorError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ConnectorError) return error;
    throw error;
  }
  throw new Error('expected a ConnectorError');
}

function rich(text: string) {
  return [{ type: 'text', plain_text: text, text: { content: text } }];
}

function page(id: string, title: string, parent: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return {
    object: 'page',
    id,
    parent,
    url: `https://www.notion.so/${id.replaceAll('-', '')}`,
    last_edited_time: '2026-10-21T08:00:00.000Z',
    properties: { title: { id: 'title', type: 'title', title: rich(title) } },
    ...extra,
  };
}

function block(id: string, type: string, content: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { object: 'block', id, type, [type]: content, has_children: false, ...extra };
}

function paragraph(id: string, text: string) {
  return block(id, 'paragraph', { rich_text: rich(text) });
}

function list(results: unknown[], nextCursor: string | null = null) {
  return { object: 'list', results, has_more: nextCursor !== null, next_cursor: nextCursor };
}

const underRoot = { type: 'page_id', page_id: ROOT };

describe('notion plugin manifest', () => {
  it('declares the Notion api, its version header, a bearer token and page resources', () => {
    const { manifest } = notionPlugin;
    expect(manifest.id).toBe('notion');
    expect(manifest.apiBase).toBe('https://api.notion.com/v1');
    expect(manifest.headers).toEqual({ 'Notion-Version': NOTION_VERSION });
    expect(NOTION_VERSION).toBe('2026-03-11');
    // Only the two documented query endpoints may be reached with the read-only POST.
    expect(manifest.queryPaths).toEqual(['/search', '/data_sources/*/query']);
    expect(manifest.auth.kind).toBe('token');
    expect(manifest.auth.placement).toEqual({ kind: 'header', name: 'Authorization', prefix: 'Bearer ' });
    expect(manifest.auth.fields).toHaveLength(1);
    expect(manifest.auth.fields[0]).toMatchObject({ key: 'token', sensitive: true, required: true });
    expect(manifest.resource).toEqual({ kind: 'page', label: '页面' });
  });

  it('gives every tool a page parameter and only page resources', () => {
    const names = [...notionPlugin.readTools, ...notionPlugin.writeTools].map(candidate => candidate.name);
    expect(names).toEqual(['notion_search', 'notion_read_page', 'notion_query_database', 'notion_create_page',
      'notion_append_text']);
    for (const name of names) {
      expect(JSON.stringify(tool(name).parameters), name).toContain('"page"');
      expect(tool(name).resource ?? 'page').toBe('page');
    }
  });

  it('sends the version header and the token on every request', async () => {
    const { http, calls } = notion({ 'GET /v1/users/me': { body: { object: 'user', id: 'bot-1', name: 'Dailybot' } } });
    await notionPlugin.verify(http);
    expect(calls[0].headers.get('notion-version')).toBe(NOTION_VERSION);
    expect(calls[0].headers.get('authorization')).toBe('Bearer ntn_test');
  });
});

describe('notion plugin account and pages', () => {
  it('verifies the token by reading the integration bot and names it after its workspace', async () => {
    const me = { object: 'user', id: 'bot-1', type: 'bot', name: 'Dailybot', avatar_url: 'https://img.test/a.png',
      bot: { workspace_name: 'Acme' } };
    const { http } = notion({ 'GET /v1/users/me': { body: me } });
    expect(await notionPlugin.verify(http)).toEqual({ login: 'Acme', name: 'Dailybot', avatarUrl: 'https://img.test/a.png' });
  });

  it('surfaces a rejected token as needs_reauth', async () => {
    const { http } = notion({ 'GET /v1/users/me': { status: 401, body: { code: 'unauthorized' } } });
    expect((await failure(notionPlugin.verify(http))).kind).toBe('needs_reauth');
  });

  it('lists the shared pages through search and walks the cursor to the asked page', async () => {
    const { http, calls } = notion({
      'POST /v1/search': call => {
        const cursor = (call.body as { start_cursor?: string }).start_cursor;
        return cursor === 'c2'
          ? { body: list([page(CHILD, '子页', underRoot)]) }
          : { body: list([page(ROOT, '周报', { type: 'workspace', workspace: true })], 'c2') };
      },
    });
    const first = await notionPlugin.listResources(http, 1);
    expect(first).toEqual({
      items: [{ id: ROOT, name: '周报', private: true, url: `https://www.notion.so/${ROOT.replaceAll('-', '')}` }],
      hasMore: true,
    });
    expect(calls[0].body).toMatchObject({ filter: { property: 'object', value: 'page' }, page_size: 100 });
    const second = await notionPlugin.listResources(http, 2);
    expect(second.items.map(item => item.id)).toEqual([CHILD]);
    expect(second.hasMore).toBe(false);
    expect(calls.slice(1).map(call => (call.body as { start_cursor?: string }).start_cursor)).toEqual([undefined, 'c2']);
  });

  it('returns an empty page when the cursor walk ends before the asked page', async () => {
    const { http } = notion({ 'POST /v1/search': { body: list([page(ROOT, '周报', underRoot)]) } });
    expect(await notionPlugin.listResources(http, 3)).toEqual({ items: [], hasMore: false });
  });
});

describe('notion plugin read tools', () => {
  it('searches and keeps only results inside the granted page', async () => {
    const results = [
      page(ROOT, '周报', { type: 'workspace', workspace: true }),
      page(CHILD, '十月周报', underRoot),
      page(GRANDCHILD, '第三周', { type: 'page_id', page_id: CHILD }),
      page(OUTSIDE, '别人的页面', { type: 'workspace', workspace: true }),
      { object: 'data_source', id: DATA_SOURCE, parent: { type: 'database_id', database_id: DATABASE },
        title: rich('任务表'), url: 'https://www.notion.so/ds' },
    ];
    const { http, calls } = notion({
      'POST /v1/search': { body: list(results) },
      [`GET /v1/pages/${CHILD}`]: { body: page(CHILD, '十月周报', underRoot) },
      [`GET /v1/databases/${DATABASE}`]: { body: { object: 'database', id: DATABASE, parent: underRoot } },
    });
    const result = await readTool('notion_search').execute({ page: ROOT, query: '周报' }, { http, repo: ROOT });
    expect(result.items).toEqual([
      expect.objectContaining({ kind: 'page', id: ROOT, title: '周报' }),
      expect.objectContaining({ kind: 'page', id: CHILD, title: '十月周报' }),
      expect.objectContaining({ kind: 'page', id: GRANDCHILD, title: '第三周' }),
      expect.objectContaining({ kind: 'database', id: DATABASE, title: '任务表' }),
    ]);
    expect(JSON.stringify(result.items)).not.toContain('别人的页面');
    // A result was left out, so the list is not everything the search matched.
    expect(result.truncated).toBe(true);
    expect(calls[0].body).toMatchObject({ query: '周报' });
    // The child was already seen in the results, so the grandchild costs no parent read.
    expect(calls.filter(call => call.path === `/v1/pages/${CHILD}`)).toHaveLength(0);
    expect(calls.filter(call => call.method === 'GET').map(call => call.path)).toEqual([`/v1/databases/${DATABASE}`]);
  });

  it('reads a granted page as text, lists its sub pages and databases and follows the cursor', async () => {
    const { http, calls } = notion({
      [`GET /v1/pages/${ROOT}`]: { body: page(ROOT, '周报', { type: 'workspace', workspace: true }) },
      [`GET /v1/blocks/${ROOT}/children`]: call => call.query.get('start_cursor') === 'next'
        ? { body: list([block('b4', 'to_do', { rich_text: rich('发周报'), checked: true }),
          block(CHILD, 'child_page', { title: '十月周报' }),
          block(DATABASE, 'child_database', { title: '任务表' })]) }
        : { body: list([block('b1', 'heading_2', { rich_text: rich('本周') }), paragraph('b2', '完成了接入'),
          block('b3', 'bulleted_list_item', { rich_text: rich('Notion 连接器') })], 'next') },
    });
    const result = await readTool('notion_read_page').execute({ page: ROOT }, { http, repo: ROOT });
    const item = result.items[0] as { title: string; text: string; children: unknown[] };
    expect(item.title).toBe('周报');
    expect(item.text).toBe(['## 本周', '完成了接入', '- Notion 连接器', '[x] 发周报', '[子页面] 十月周报', '[数据库] 任务表']
      .join('\n'));
    expect(item.children).toEqual([
      { kind: 'page', id: CHILD, title: '十月周报' },
      { kind: 'database', id: DATABASE, title: '任务表' },
    ]);
    expect(result.truncated).toBe(false);
    expect(calls.find(call => call.path.endsWith('/children'))?.query.get('page_size')).toBe('100');
  });

  it('reads a sub page only after proving it sits under the granted page', async () => {
    const { http } = notion({
      [`GET /v1/pages/${GRANDCHILD}`]: { body: page(GRANDCHILD, '第三周', { type: 'page_id', page_id: CHILD }) },
      [`GET /v1/pages/${CHILD}`]: { body: page(CHILD, '十月周报', underRoot) },
      [`GET /v1/blocks/${GRANDCHILD}/children`]: { body: list([paragraph('b1', '内容')]) },
    });
    const result = await readTool('notion_read_page').execute({ page: ROOT, subpage: GRANDCHILD }, { http, repo: ROOT });
    expect((result.items[0] as { text: string }).text).toBe('内容');
  });

  it('refuses a sub page outside the granted page without reading its content', async () => {
    const { http, calls } = notion({
      [`GET /v1/pages/${OUTSIDE}`]: { body: page(OUTSIDE, '别人的', { type: 'workspace', workspace: true }) },
    });
    const error = await failure(readTool('notion_read_page').execute({ page: ROOT, subpage: OUTSIDE }, { http, repo: ROOT }));
    expect(error.kind).toBe('forbidden');
    expect(error.message).toContain('授权');
    expect(calls.some(call => call.path.endsWith('/children'))).toBe(false);
  });

  it('clips a long page and marks it truncated', async () => {
    const long = '字'.repeat(CONNECTOR_BODY_CHARACTERS + 10);
    const { http } = notion({
      [`GET /v1/pages/${ROOT}`]: { body: page(ROOT, '长文', underRoot) },
      [`GET /v1/blocks/${ROOT}/children`]: { body: list([paragraph('b1', long)]) },
    });
    const result = await readTool('notion_read_page').execute({ page: ROOT }, { http, repo: ROOT });
    expect(Array.from((result.items[0] as { text: string }).text).length).toBe(CONNECTOR_BODY_CHARACTERS + 1);
    expect(result.truncated).toBe(true);
  });

  it('rejects a malformed page id before making any request', async () => {
    const { http, calls } = notion({});
    const error = await failure(readTool('notion_read_page').execute({ page: '../users' }, { http, repo: '../users' }));
    expect(error.kind).toBe('invalid');
    expect(calls).toHaveLength(0);
  });

  it('queries a database under the granted page and returns its rows as plain values', async () => {
    const row = {
      object: 'page',
      id: NEW_PAGE,
      url: 'https://www.notion.so/row',
      properties: {
        名称: { type: 'title', title: rich('接入 Notion') },
        状态: { type: 'status', status: { name: '进行中' } },
        负责人: { type: 'people', people: [{ name: 'Miracle' }] },
        截止: { type: 'date', date: { start: '2026-10-23', end: null } },
        标签: { type: 'multi_select', multi_select: [{ name: '连接器' }, { name: '夜间' }] },
        完成: { type: 'checkbox', checkbox: false },
        估时: { type: 'number', number: 3 },
      },
    };
    const { http, calls } = notion({
      [`GET /v1/databases/${DATABASE}`]: { body: { object: 'database', id: DATABASE, parent: underRoot,
        title: rich('任务表'), data_sources: [{ id: DATA_SOURCE, name: '任务表' }] } },
      [`GET /v1/data_sources/${DATA_SOURCE}`]: { body: { object: 'data_source', id: DATA_SOURCE,
        parent: { type: 'database_id', database_id: DATABASE } } },
      [`POST /v1/data_sources/${DATA_SOURCE}/query`]: { body: list([row], 'more') },
    });
    const result = await readTool('notion_query_database').execute(
      { page: ROOT, database: DATABASE, limit: 5 },
      { http, repo: ROOT }
    );
    expect(result.items).toEqual([{
      id: NEW_PAGE,
      title: '接入 Notion',
      url: 'https://www.notion.so/row',
      properties: { 名称: '接入 Notion', 状态: '进行中', 负责人: 'Miracle', 截止: '2026-10-23', 标签: '连接器、夜间', 完成: '否', 估时: '3' },
    }]);
    expect(result.truncated).toBe(true);
    const query = calls.find(call => call.method === 'POST');
    expect(query?.body).toMatchObject({ page_size: 5 });
  });

  it('refuses to query a database that is not under the granted page', async () => {
    const { http, calls } = notion({
      [`GET /v1/databases/${DATABASE}`]: { body: { object: 'database', id: DATABASE,
        parent: { type: 'workspace', workspace: true }, data_sources: [{ id: DATA_SOURCE }] } },
    });
    const error = await failure(readTool('notion_query_database').execute({ page: ROOT, database: DATABASE }, { http, repo: ROOT }));
    expect(error.kind).toBe('forbidden');
    expect(calls.some(call => call.method === 'POST')).toBe(false);
  });

  it('refuses a data source the database lists but that belongs to another database', async () => {
    const { http, calls } = notion({
      [`GET /v1/databases/${DATABASE}`]: { body: { object: 'database', id: DATABASE, parent: underRoot,
        data_sources: [{ id: DATA_SOURCE }] } },
      [`GET /v1/data_sources/${DATA_SOURCE}`]: { body: { object: 'data_source', id: DATA_SOURCE,
        parent: { type: 'database_id', database_id: OUTSIDE } } },
    });
    const error = await failure(readTool('notion_query_database').execute({ page: ROOT, database: DATABASE }, { http, repo: ROOT }));
    expect(error.kind).toBe('forbidden');
    expect(calls.some(call => call.method === 'POST')).toBe(false);
  });

  it('bounds the length of every free-text and id parameter', () => {
    const schema = (name: string, key: string) => {
      const parameters = readTool(name).parameters as { properties: Record<string, { maxLength?: number }> };
      return parameters.properties[key].maxLength;
    };
    expect(NOTION_ID_CHARACTERS).toBe(36);
    expect(schema('notion_search', 'query')).toBe(NOTION_QUERY_CHARACTERS);
    expect(schema('notion_search', 'page')).toBe(NOTION_ID_CHARACTERS);
    expect(schema('notion_read_page', 'subpage')).toBe(NOTION_ID_CHARACTERS);
    expect(schema('notion_query_database', 'database')).toBe(NOTION_ID_CHARACTERS);
  });
});

describe('notion plugin write tools', () => {
  it('previews a new page and an append without any request', () => {
    expect(writeTool('notion_create_page').preview({ page: ROOT, title: '十月总结', body: '正文' })).toEqual({
      target: `Notion 页面 ${ROOT}`,
      title: '新建子页面：十月总结',
      body: '正文',
    });
    expect(writeTool('notion_append_text').preview({ page: ROOT, body: '补充' })).toEqual({
      target: `Notion 页面 ${ROOT}`,
      title: '在页面末尾追加文字',
      body: '补充',
    });
  });

  it('creates a page under the granted page with paragraphs and one marker line last', async () => {
    const { http, calls } = notion({
      'POST /v1/pages': { body: { object: 'page', id: NEW_PAGE, url: 'https://www.notion.so/new' } },
    });
    const body = `第一段\n第二行\n\n${'长'.repeat(2500)}`;
    const receipt = await writeTool('notion_create_page').send(
      { page: ROOT, title: '十月总结', body },
      { http, repo: ROOT, marker: MARKER }
    );
    expect(receipt).toEqual({ id: NEW_PAGE, url: 'https://www.notion.so/new' });
    type Paragraph = { paragraph: { rich_text: { text: { content: string } }[] } };
    const sent = calls[0].body as { parent: unknown; properties: unknown; children: Paragraph[] };
    expect(calls[0].method).toBe('POST');
    expect(sent.parent).toEqual({ type: 'page_id', page_id: ROOT });
    expect(sent.properties).toEqual({ title: { title: [{ type: 'text', text: { content: '十月总结' } }] } });
    const texts = sent.children.map(child => child.paragraph.rich_text.map(part => part.text.content));
    expect(texts[0]).toEqual(['第一段\n第二行']);
    expect(texts[1].map(part => part.length)).toEqual([2000, 500]);
    expect(texts.at(-1)).toEqual([markerComment(MARKER)]);
    expect(JSON.stringify(sent).split(MARKER)).toHaveLength(2);
  });

  it('appends paragraphs to the granted page with the marker last', async () => {
    const { http, calls } = notion({
      [`PATCH /v1/blocks/${ROOT}/children`]: { body: list([paragraph('nb1', '补充'), paragraph('nb2', markerComment(MARKER))]) },
    });
    const receipt = await writeTool('notion_append_text').send({ page: ROOT, body: '补充' }, { http, repo: ROOT, marker: MARKER });
    expect(receipt).toEqual({ id: 'nb1', url: `https://www.notion.so/${ROOT.replaceAll('-', '')}` });
    expect(calls[0].method).toBe('PATCH');
    expect((calls[0].body as { children: unknown[] }).children).toHaveLength(2);
  });

  it('keeps a write within the 100 block limit by merging extra paragraphs', async () => {
    const { http, calls } = notion({ [`PATCH /v1/blocks/${ROOT}/children`]: { body: list([paragraph('nb1', 'x')]) } });
    const body = Array.from({ length: 150 }, (_, index) => `段落 ${index}`).join('\n\n');
    await writeTool('notion_append_text').send({ page: ROOT, body }, { http, repo: ROOT, marker: MARKER });
    const children = (calls[0].body as { children: unknown[] }).children;
    expect(children).toHaveLength(100);
    expect(JSON.stringify(children)).toContain('段落 149');
  });

  it('splits rich text by UTF-16 length without breaking an emoji in half', async () => {
    const { http, calls } = notion({ [`PATCH /v1/blocks/${ROOT}/children`]: { body: list([paragraph('nb1', 'x')]) } });
    await writeTool('notion_append_text').send({ page: ROOT, body: `a${'😀'.repeat(1500)}` }, { http, repo: ROOT, marker: MARKER });
    type Paragraph = { paragraph: { rich_text: { text: { content: string } }[] } };
    const first = (calls[0].body as { children: Paragraph[] }).children[0];
    const parts = first.paragraph.rich_text.map(part => part.text.content);
    expect(parts.map(part => part.length)).toEqual([1999, 1002]);
    expect(parts.join('')).toBe(`a${'😀'.repeat(1500)}`);
    expect(parts.every(part => !/[\uD800-\uDBFF]$/u.test(part))).toBe(true);
  });

  it('treats an accepted write without a usable receipt as uncertain', async () => {
    const { http } = notion({ 'POST /v1/pages': { body: { object: 'page' } } });
    const error = await failure(writeTool('notion_create_page').send(
      { page: ROOT, title: 't', body: 'b' },
      { http, repo: ROOT, marker: MARKER }
    ));
    expect(error.kind).toBe('uncertain');
  });

  it('never uses the read-only POST for a write', async () => {
    const { http, calls } = notion({
      'POST /v1/pages': { body: { object: 'page', id: NEW_PAGE, url: 'https://www.notion.so/new' } },
      [`PATCH /v1/blocks/${ROOT}/children`]: { body: list([paragraph('nb1', 'x')]) },
    });
    const spy = { ...http, postJson: () => Promise.reject(new Error('postJson used for a write')) };
    await writeTool('notion_create_page').send({ page: ROOT, title: 't', body: 'b' }, { http: spy, repo: ROOT, marker: MARKER });
    await writeTool('notion_append_text').send({ page: ROOT, body: 'b' }, { http: spy, repo: ROOT, marker: MARKER });
    expect(calls.map(call => call.method)).toEqual(['POST', 'PATCH']);
  });
});

describe('notion plugin reconcile', () => {
  const recent = '2026-10-22T10:00:00.000Z';
  const old = '2026-10-01T00:00:00.000Z';

  it('finds an appended marker by walking the page to its end', async () => {
    const { http } = notion({
      [`GET /v1/blocks/${ROOT}/children`]: call => call.query.get('start_cursor') === 'c2'
        ? { body: list([paragraph('nb1', '补充'), paragraph('nb2', markerComment(MARKER))]) }
        : { body: list([paragraph('b1', '旧内容')], 'c2') },
    });
    const found = await writeTool('notion_append_text').reconcile(
      { page: ROOT, body: '补充' },
      { http, repo: ROOT, marker: MARKER, since: SINCE }
    );
    expect(found).toEqual({ id: 'nb2', url: `https://www.notion.so/${ROOT.replaceAll('-', '')}` });
  });

  it('reports an append as absent only when the whole page was read without the marker', async () => {
    const { http } = notion({ [`GET /v1/blocks/${ROOT}/children`]: { body: list([paragraph('b1', '旧内容')]) } });
    const found = await writeTool('notion_append_text').reconcile(
      { page: ROOT, body: 'x' },
      { http, repo: ROOT, marker: MARKER, since: SINCE }
    );
    expect(found).toBe('absent');
  });

  it('leaves an append undetermined when the page is longer than the read-back cap', async () => {
    const { http } = notion({ [`GET /v1/blocks/${ROOT}/children`]: { body: list([paragraph('b1', '旧')], 'again') } });
    const found = await writeTool('notion_append_text').reconcile(
      { page: ROOT, body: 'x' },
      { http, repo: ROOT, marker: MARKER, since: SINCE }
    );
    expect(found).toBeUndefined();
  });

  it('finds a created page among the recent sub pages by its marker', async () => {
    const { http, calls } = notion({
      [`GET /v1/blocks/${ROOT}/children`]: { body: list([
        block(CHILD, 'child_page', { title: '旧页' }, { created_time: old }),
        block(GRANDCHILD, 'child_page', { title: '十月总结' }, { created_time: recent }),
        block(NEW_PAGE, 'child_page', { title: '十月总结' }, { created_time: recent }),
      ]) },
      [`GET /v1/blocks/${GRANDCHILD}/children`]: { body: list([paragraph('x1', '别的')]) },
      [`GET /v1/blocks/${NEW_PAGE}/children`]: { body: list([paragraph('x2', '正文'), paragraph('x3', markerComment(MARKER))]) },
    });
    const found = await writeTool('notion_create_page').reconcile(
      { page: ROOT, title: '十月总结', body: '正文' },
      { http, repo: ROOT, marker: MARKER, since: SINCE }
    );
    expect(found).toEqual({ id: NEW_PAGE, url: `https://www.notion.so/${NEW_PAGE.replaceAll('-', '')}` });
    expect(calls.some(call => call.path === `/v1/blocks/${CHILD}/children`)).toBe(false);
  });

  it('reports a created page as absent when no recent sub page carries the marker', async () => {
    const { http } = notion({
      [`GET /v1/blocks/${ROOT}/children`]: { body: list([block(CHILD, 'child_page', { title: '旧页' }, { created_time: old })]) },
    });
    const found = await writeTool('notion_create_page').reconcile(
      { page: ROOT, title: 't', body: 'b' },
      { http, repo: ROOT, marker: MARKER, since: SINCE }
    );
    expect(found).toBe('absent');
  });

  it('lets a failed read during reconcile propagate instead of claiming nothing was sent', async () => {
    const { http } = notion({ [`GET /v1/blocks/${ROOT}/children`]: { status: 503, body: {} } });
    const error = await failure(writeTool('notion_append_text').reconcile(
      { page: ROOT, body: 'x' },
      { http, repo: ROOT, marker: MARKER, since: SINCE }
    ));
    expect(error.kind).toBe('unavailable');
  });
});
