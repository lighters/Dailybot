import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_BODY_CHARACTERS,
  ConnectorError,
  resourceFits,
  resourceWritable,
  type ConnectorHttp,
  type ConnectorReadTool,
  type ConnectorWriteTool,
} from '../src/connectors/framework/contract.js';
import { createConnectorHttp, type ConnectorFetch } from '../src/connectors/framework/http.js';
import { feishuPlugin } from '../src/connectors/plugins/feishu/index.js';

const TOKEN = 't-test';
const CHAT = 'chat:oc_a0553eda9014c201e6969b478895c230';
const CHAT_LINK = 'https://applink.feishu.cn/client/chat/open?openChatId=oc_1';
const DOC_ID = 'doxcnAJ9VRRJqVMYZ1MyKnavXWe';
const PAGE = `page:${DOC_ID}`;
const NODE = 'wikcnAJ9VRRJqVMYZ1MyKnavXWe';
const WIKI = `https://acme.feishu.cn/wiki/${NODE}`;
const GET_NODE = 'GET /wiki/v2/spaces/get_node';
const node = { node_type: 'origin', node_token: NODE, obj_type: 'docx', obj_token: DOC_ID };

interface Seen {
  method: string;
  url: URL;
  headers: Headers;
  body: Record<string, unknown> | undefined;
}
type Route = (request: Seen) => unknown;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const ok = (data: unknown) => ({ code: 0, msg: 'success', data });

/** A fake Feishu open platform: routes on "METHOD /path" (without /open-apis) and records every request. */
function feishu(routes: Record<string, Route>, token: string | null = TOKEN, apiBase = feishuPlugin.manifest.apiBase) {
  const seen: Seen[] = [];
  const fetch: ConnectorFetch = async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const text = typeof init?.body === 'string' ? init.body : undefined;
    const body = text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>);
    const request: Seen = { method, url, headers: new Headers(init?.headers), body };
    seen.push(request);
    const route = routes[`${method} ${url.pathname.replace(/^\/open-apis/u, '')}`];
    if (route === undefined) return json({ code: 1254000, msg: 'not found' }, 404);
    const answer = route(request);
    return answer instanceof Response ? answer : json(answer);
  };
  return { http: createConnectorHttp({ ...feishuPlugin.manifest, apiBase }, token ?? undefined, fetch), seen };
}

function readTool(name: string): ConnectorReadTool {
  const tool = feishuPlugin.readTools.find(candidate => candidate.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool;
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

function chats(from: number, count: number) {
  return Array.from({ length: count }, (_, index) => ({ chat_id: `oc_${from + index}`, name: `群 ${from + index}` }));
}

const message = (id: string, createTime: string, msgType: string, content: unknown, extra: Record<string, unknown> = {}) => ({
  message_id: id,
  msg_type: msgType,
  create_time: createTime,
  deleted: false,
  sender: { id: 'ou_1', id_type: 'open_id', sender_type: 'user' },
  body: { content: JSON.stringify(content) },
  ...extra,
});

describe('feishu connector plugin', () => {
  it('declares app credentials with the secret as the only sensitive field and chat/page tools', () => {
    const { manifest } = feishuPlugin;
    expect(manifest.id).toBe('feishu');
    expect(manifest.apiBase).toBe('https://open.feishu.cn/open-apis');
    expect(manifest.auth.kind).toBe('app_credentials');
    expect(manifest.auth.tokenField).toBe('app_secret');
    expect(manifest.auth.placement).toEqual({ kind: 'header', name: 'Authorization', prefix: 'Bearer ' });
    expect(manifest.auth.fields.filter(field => field.sensitive).map(field => field.key)).toEqual(['app_secret']);
    expect(manifest.auth.fields.map(field => field.key)).toEqual(['domain', 'app_id', 'app_secret']);
    expect(manifest.auth.fields[0]).toMatchObject({
      defaultValue: 'feishu.cn',
      options: [
        { value: 'feishu.cn', tokenUrl: 'https://open.feishu.cn/app' },
        { value: 'larksuite.com', tokenUrl: 'https://open.larksuite.com/app' },
      ],
    });
    expect(manifest.resource.exactLookup).toBe(true);
    expect(manifest.resource.pasteHint).toContain('知识库');
    expect(manifest.auth.scopesHint).toContain('wiki:node:read');
    expect(manifest.auth.scopesHint).toContain('wiki:wiki:readonly');
    expect(manifest.auth.scopesHint).toContain('im:message.group_msg');
    expect(feishuPlugin.writeTools.map(tool => tool.name)).toEqual(['feishu_send_message']);
    expect(feishuPlugin.writeTools[0].resource).toBe('chat');
    expect(manifest.auth.scopesHint).toContain('im:message:send_as_bot');
    expect(readTool('feishu_get_chat').resource).toBe('chat');
    expect(readTool('feishu_read_messages').resource).toBe('chat');
    expect(readTool('feishu_read_doc').resource).toBe('page');
    expect(readTool('feishu_read_messages').parameters).toHaveProperty('properties.chat');
    expect(readTool('feishu_read_doc').parameters).toHaveProperty('properties.page');
  });

  it('a granted chat id cannot be used to read a document with the same tool kind', () => {
    expect(resourceFits(feishuPlugin, readTool('feishu_read_doc'), CHAT)).toBe(false);
    expect(resourceFits(feishuPlugin, readTool('feishu_read_messages'), PAGE)).toBe(false);
    expect(resourceFits(feishuPlugin, readTool('feishu_read_doc'), PAGE)).toBe(true);
    // Only chats have a write tool, so a granted document is read-only although the connector can send.
    expect(resourceWritable(feishuPlugin, CHAT)).toBe(true);
    expect(resourceWritable(feishuPlugin, PAGE)).toBe(false);
  });

  it('exchanges the app id and secret for a tenant token without any credential attached', async () => {
    const { http, seen } = feishu(
      {
        'POST /auth/v3/tenant_access_token/internal': () => ({ code: 0, msg: 'ok', tenant_access_token: 't-new', expire: 7200 }),
      },
      null
    );
    if (feishuPlugin.manifest.auth.kind !== 'app_credentials') throw new Error('expected app credentials');
    const exchanged = await feishuPlugin.manifest.auth.exchange({ app_id: 'cli_1', app_secret: 's3cret' }, http);
    expect(exchanged).toEqual({ token: 't-new', expiresInSeconds: 7200 });
    expect(seen[0].body).toEqual({ app_id: 'cli_1', app_secret: 's3cret' });
    expect(seen[0].headers.get('authorization')).toBeNull();
  });

  it.each([[10005, 400], [10014, 200], [10015, 400]])('explains rejected credentials (%i) without echoing them', async (code, status) => {
    const { http } = feishu(
      { 'POST /auth/v3/tenant_access_token/internal': () => json({ code, msg: 'app secret invalid: s3cret' }, status) },
      null
    );
    if (feishuPlugin.manifest.auth.kind !== 'app_credentials') throw new Error('expected app credentials');
    const error = await failure(feishuPlugin.manifest.auth.exchange({ app_id: 'cli_1', app_secret: 's3cret' }, http));
    expect(error.kind).toBe('needs_reauth');
    expect(error.message).toContain('服务域');
    expect(error.message).not.toContain('s3cret');
  });

  it('does not ask for new credentials when token exchange is temporarily throttled', async () => {
    const { http } = feishu({ 'POST /auth/v3/tenant_access_token/internal': () => ({ code: 99991400 }) }, null);
    const auth = feishuPlugin.manifest.auth;
    if (auth.kind !== 'app_credentials') throw new Error('expected app credentials');
    await expect(auth.exchange({ app_id: 'cli_1', app_secret: 'stub' }, http)).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('verifies through the bot info and names the account after the app', async () => {
    const { http, seen } = feishu({
      'GET /bot/v3/info': () => ({
        code: 0,
        msg: 'ok',
        bot: { app_name: '周报助手', open_id: 'ou_bot', avatar_url: 'https://example.feishu.cn/a.png', activate_status: 2 },
      }),
    });
    expect(await feishuPlugin.verify(http)).toEqual({
      login: 'ou_bot',
      name: '周报助手',
      avatarUrl: 'https://example.feishu.cn/a.png',
    });
    expect(seen[0].headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('refuses a bot that is disabled in the tenant', async () => {
    const { http } = feishu({ 'GET /bot/v3/info': () => ({ code: 0, bot: { app_name: 'x', open_id: 'ou_bot', activate_status: 1 } }) });
    expect((await failure(feishuPlugin.verify(http))).kind).toBe('forbidden');
  });

  it('requires a stable bot identity and does not expose an avatar URL outside the selected service', async () => {
    const missing = feishu({ 'GET /bot/v3/info': () => ({ code: 0, bot: { activate_status: 2 } }) });
    await expect(feishuPlugin.verify(missing.http)).rejects.toMatchObject({ kind: 'invalid' });
    const other = feishu({
      'GET /bot/v3/info': () => ({
        code: 0, bot: { open_id: 'ou_bot', activate_status: 2, avatar_url: 'https://example.larksuite.com/a.png' },
      }),
    });
    expect(await feishuPlugin.verify(other.http)).not.toHaveProperty('avatarUrl');
  });

  it('maps a non-zero code in a 200 reply: an invalid token asks for re-entry, a missing scope is forbidden', async () => {
    const expired = feishu({ 'GET /bot/v3/info': () => ({ code: 99991663, msg: 'Invalid access token' }) });
    expect((await failure(feishuPlugin.verify(expired.http))).kind).toBe('needs_reauth');
    const scope = feishu({ 'GET /im/v1/chats/oc_1': () => ({ code: 99991672, msg: 'Access denied' }) });
    const error = await failure(readTool('feishu_get_chat').execute({ chat: 'chat:oc_1' }, { http: scope.http, repo: 'chat:oc_1' }));
    expect(error.kind).toBe('forbidden');
    const notIn = feishu({ 'GET /im/v1/messages': () => ({ code: 230002, msg: 'Bot is not in the chat' }) });
    const read = readTool('feishu_read_messages').execute({ chat: 'chat:oc_1' }, { http: notIn.http, repo: 'chat:oc_1' });
    const notInError = await failure(read);
    expect(notInError.kind).toBe('forbidden');
    expect(notInError.message).toContain('机器人不在这个群里');
  });

  it('lists the documents in the app space and the first page of chats on page 1, with prefixed ids', async () => {
    const { http, seen } = feishu({
      'GET /im/v1/chats': () => ok({ items: chats(1, 2), has_more: true, page_token: 'p2' }),
      'GET /drive/v1/files': () =>
        ok({
          files: [
            { token: DOC_ID, name: '周报', type: 'docx', url: `https://example.feishu.cn/docx/${DOC_ID}` },
            { token: 'fldcn1', name: '文件夹', type: 'folder', url: 'https://example.feishu.cn/drive/folder/fldcn1' },
          ],
          has_more: false,
        }),
    });
    const first = await feishuPlugin.listResources(http, 1);
    expect(first.hasMore).toBe(true);
    expect(first.items).toEqual([
      { id: PAGE, name: '文档 · 周报', private: true, url: `https://example.feishu.cn/docx/${DOC_ID}` },
      { id: 'chat:oc_1', name: '群 · 群 1', private: true, url: '' },
      { id: 'chat:oc_2', name: '群 · 群 2', private: true, url: '' },
    ]);
    const chatQuery = seen.find(request => request.url.pathname.endsWith('/im/v1/chats'))?.url.searchParams;
    expect(chatQuery?.get('sort_type')).toBe('ByCreateTimeAsc');
    expect(chatQuery?.get('page_token')).toBeNull();
  });

  it('later pages walk the chat cursor from the start and end when has_more is false', async () => {
    const { http, seen } = feishu({
      'GET /im/v1/chats': request => {
        const token = request.url.searchParams.get('page_token');
        if (!token) return ok({ items: chats(1, 2), has_more: true, page_token: 'p2' });
        if (token === 'p2') return ok({ items: chats(3, 2), has_more: true, page_token: 'p3' });
        return ok({ items: chats(5, 1), has_more: false });
      },
    });
    const third = await feishuPlugin.listResources(http, 3);
    expect(third).toEqual({ items: [{ id: 'chat:oc_5', name: '群 · 群 5', private: true, url: '' }], hasMore: false });
    expect(seen.map(request => request.url.searchParams.get('page_token'))).toEqual([null, 'p2', 'p3']);
    expect(seen.some(request => request.url.pathname.endsWith('/drive/v1/files'))).toBe(false);
    expect(await feishuPlugin.listResources(http, 4)).toEqual({ items: [], hasMore: false });
  });

  it('leaves out chats without a chat id', async () => {
    const { http } = feishu({
      'GET /im/v1/chats': () => ok({ items: [{ name: '无 id' }, ...chats(1, 1)], has_more: false }),
      'GET /drive/v1/files': () => ok({ files: [], has_more: false }),
    });
    expect((await feishuPlugin.listResources(http, 1)).items.map(item => item.id)).toEqual(['chat:oc_1']);
  });

  it('still lists chats when the app has no drive scope', async () => {
    const { http } = feishu({
      'GET /im/v1/chats': () => ok({ items: chats(1, 1), has_more: false }),
      'GET /drive/v1/files': () => ({ code: 99991672, msg: 'Access denied' }),
    });
    const first = await feishuPlugin.listResources(http, 1);
    expect(first.items.map(item => item.id)).toEqual(['chat:oc_1']);
    expect(first.warnings).toEqual([expect.stringContaining('drive:drive:readonly')]);
  });

  it('lists documents with a clear warning when group membership is unavailable, but never hides a token error', async () => {
    const { http } = feishu({
      'GET /im/v1/chats': () => json({ code: 99991672, msg: 'internal reason' }, 400),
      'GET /drive/v1/files': () => ok({ files: [{ token: DOC_ID, name: '周报', type: 'docx' }] }),
    });
    const first = await feishuPlugin.listResources(http, 1);
    expect(first.items.map(item => item.id)).toEqual([PAGE]);
    expect(first.warnings).toEqual([expect.stringContaining('im:chat:readonly')]);
    expect(JSON.stringify(first)).not.toContain('internal reason');
    const expired = feishu({ 'GET /im/v1/chats': () => json({ code: 99991663 }, 400) });
    await expect(feishuPlugin.listResources(expired.http, 1)).rejects.toMatchObject({ kind: 'needs_reauth' });
  });

  it('keeps only valid resource ids and matching document links on the connected service', async () => {
    const url = `https://acme.feishu.cn/docx/${DOC_ID}`;
    const files = [
      { token: DOC_ID, url: `${url}?from=copy#section` },
      { token: DOC_ID, url: `https://acme.larksuite.com/docx/${DOC_ID}` },
      { token: DOC_ID, url: `https://acme.feishu.cn/docx/${'x'.repeat(27)}` },
      { token: DOC_ID, url: 'https://other.example' },
      { token: '', url },
    ].map(file => ({ ...file, type: 'docx' }));
    const { http } = feishu({
      'GET /im/v1/chats': () => ok({ items: [{ chat_id: 'wrong' }] }),
      'GET /drive/v1/files': () => ok({ files }),
    });
    expect((await feishuPlugin.listResources(http, 1)).items.map(item => item.url)).toEqual([url, '', '', '']);
  });

  it('gets a granted chat without its member ids', async () => {
    const { http, seen } = feishu({
      'GET /im/v1/chats/oc_1': () =>
        ok({ name: '周会群', description: '每周一例会', user_count: '12', external: false, chat_status: 'normal', owner_id: 'ou_x' }),
    });
    const result = await readTool('feishu_get_chat').execute({ chat: 'chat:oc_1' }, { http, repo: 'chat:oc_1' });
    expect(result).toEqual({
      items: [{ chat: 'chat:oc_1', name: '周会群', description: '每周一例会', memberCount: 12, external: false, status: 'normal' }],
      urls: [],
      truncated: false,
    });
    expect(seen[0].url.pathname).toBe('/open-apis/im/v1/chats/oc_1');
  });

  it('rejects a malformed chat id before any request', async () => {
    const { http, seen } = feishu({});
    const error = await failure(readTool('feishu_get_chat').execute({ chat: 'chat:../x' }, { http, repo: 'chat:../x' }));
    expect(error.kind).toBe('invalid');
    expect(seen).toHaveLength(0);
  });

  it('reads the newest messages in reading order, with text from text and rich-text messages', async () => {
    const newestFirst = [
      message('om_4', '1761100000000', 'image', { image_key: 'img_1' }),
      message('om_3', '1761099000000', 'post', {
        title: '纪要',
        content: [[{ tag: 'text', text: '第一行' }, { tag: 'a', text: '链接', href: 'https://x.test' }], [{ tag: 'at', user_name: '张敏' }]],
      }),
      message('om_2', '1761098000000', 'text', { text: '大家好' }, { sender: { id: 'cli_1', id_type: 'app_id', sender_type: 'app' } }),
      message('om_1', '1761097000000', 'text', { text: '早' }),
    ];
    const { http, seen } = feishu({ 'GET /im/v1/messages': () => ok({ items: newestFirst, has_more: true, page_token: 'n' }) });
    const result = await readTool('feishu_read_messages').execute(
      { chat: 'chat:oc_1', since: '2026-10-20T00:00:00Z', limit: 3 },
      { http, repo: 'chat:oc_1' }
    );
    const query = Object.fromEntries(seen[0].url.searchParams);
    expect(query).toMatchObject({
      container_id_type: 'chat',
      container_id: 'oc_1',
      sort_type: 'ByCreateTimeDesc',
      page_size: '4',
      start_time: String(Date.parse('2026-10-20T00:00:00Z') / 1000),
    });
    expect(result.truncated).toBe(true);
    expect(result.items).toEqual([
      { id: 'om_2', time: new Date(1761098000000).toISOString(), sender: 'app', type: 'text', text: '大家好' },
      { id: 'om_3', time: new Date(1761099000000).toISOString(), sender: 'user', type: 'post', text: '纪要\n第一行链接\n@张敏' },
      { id: 'om_4', time: new Date(1761100000000).toISOString(), sender: 'user', type: 'image', text: '[image]' },
    ]);
  });

  it('marks recalled messages and clips long text', async () => {
    const long = '长'.repeat(CONNECTOR_BODY_CHARACTERS + 5);
    const { http } = feishu({
      'GET /im/v1/messages': () =>
        ok({
          items: [
            message('om_2', '1761098000000', 'text', { text: long }),
            message('om_1', '1761097000000', 'text', { text: 'This message was recalled' }, { deleted: true }),
          ],
          has_more: false,
        }),
    });
    const result = await readTool('feishu_read_messages').execute({ chat: 'chat:oc_1' }, { http, repo: 'chat:oc_1' });
    const [recalled, clipped] = result.items as { text: string }[];
    expect(recalled.text).toBe('[已撤回]');
    expect(Array.from(clipped.text)).toHaveLength(CONNECTOR_BODY_CHARACTERS + 1);
    expect(result.truncated).toBe(true);
  });

  it('rejects an unreadable since time before any request', async () => {
    const { http, seen } = feishu({});
    const read = readTool('feishu_read_messages').execute({ chat: 'chat:oc_1', since: '昨天' }, { http, repo: 'chat:oc_1' });
    expect((await failure(read)).kind).toBe('invalid');
    expect(seen).toHaveLength(0);
  });

  it('reads a granted document title and its plain text, clipped', async () => {
    const long = '字'.repeat(CONNECTOR_BODY_CHARACTERS + 1);
    const { http, seen } = feishu({
      [`GET /docx/v1/documents/${DOC_ID}`]: () => ok({ document: { document_id: DOC_ID, revision_id: 7, title: '周报' } }),
      [`GET /docx/v1/documents/${DOC_ID}/raw_content`]: () => ok({ content: long }),
    });
    const result = await readTool('feishu_read_doc').execute({ page: PAGE }, { http, repo: PAGE });
    const [doc] = result.items as { page: string; title: string; revision: number; text: string }[];
    expect(doc.page).toBe(PAGE);
    expect(doc.title).toBe('周报');
    expect(doc.revision).toBe(7);
    expect(Array.from(doc.text)).toHaveLength(CONNECTOR_BODY_CHARACTERS + 1);
    expect(result.truncated).toBe(true);
    expect(seen[1].url.searchParams.get('lang')).toBe('0');
  });

  it('rejects a document id that is not a 27-character docx id', async () => {
    const { http, seen } = feishu({});
    const error = await failure(readTool('feishu_read_doc').execute({ page: 'page:abc' }, { http, repo: 'page:abc' }));
    expect(error.kind).toBe('invalid');
    expect(seen).toHaveLength(0);
  });

  it('classifies HTTP 400 replies by their body code, falling back to the status for unknown codes', async () => {
    const cases: [number, string][] = [
      [99991663, 'needs_reauth'],
      [99991665, 'needs_reauth'],
      [99991672, 'forbidden'],
      [230002, 'forbidden'],
      [99991400, 'rate_limited'],
      [1770002, 'not_found'],
      [1770001, 'invalid'],
    ];
    for (const [code, kind] of cases) {
      const { http } = feishu({ 'GET /im/v1/chats/oc_1': () => json({ code, msg: 'refused' }, 400) });
      const error = await failure(readTool('feishu_get_chat').execute({ chat: 'chat:oc_1' }, { http, repo: 'chat:oc_1' }));
      expect([code, error.kind]).toEqual([code, kind]);
    }
  });
});

describe('feishu check a pasted link or id', () => {
  const check = (http: ConnectorHttp, input: string) => {
    if (!feishuPlugin.checkResource) throw new Error('feishu has no checkResource');
    return feishuPlugin.checkResource(http, input);
  };
  const docRoute = { [`GET /docx/v1/documents/${DOC_ID}`]: () => ok({ document: { document_id: DOC_ID, title: '周报' } }) };

  it('resolves only the explicit wiki link, then verifies the underlying docx id and title', async () => {
    const { http, seen } = feishu({ ...docRoute, [GET_NODE]: () => ok({ node: { ...node, origin_node_token: NODE, title: '另一个标题' } }) });
    const result = await check(http, WIKI + '/?from=copy&share=private#location');
    expect(result).toEqual({ id: PAGE, name: '文档 · 周报', url: WIKI, private: true });
    expect(seen.map(({ method, url }) => [method, url.pathname, url.search])).toEqual([
      ['GET', '/open-apis/wiki/v2/spaces/get_node', `?token=${NODE}`],
      ['GET', `/open-apis/docx/v1/documents/${DOC_ID}`, ''],
    ]);
    expect(resourceWritable(feishuPlugin, result!.id)).toBe(false);
  });

  it('never follows shortcuts, mismatched nodes, non-docx objects or malformed document tokens', async () => {
    for (const invalid of [
      { node_type: 'shortcut', origin_node_token: 'different' }, { node_type: undefined }, { origin_node_token: 'other' },
      { node_token: 'other' }, { node_token: undefined }, { obj_type: 'sheet' }, { obj_type: 'doc' }, { obj_type: 'file' },
      { obj_token: 'bad/value' }, { obj_token: undefined }, { obj_token: [DOC_ID] }, { obj_token: 'x'.repeat(28) },
    ]) {
      const { http, seen } = feishu({ [GET_NODE]: () => ok({ node: { ...node, ...invalid } }), ...docRoute });
      const error = await failure(check(http, WIKI));
      expect(error.kind).toBe('invalid');
      expect(error.message).toContain('请');
      expect(seen).toHaveLength(1);
    }
  });

  it.each([
    ['feishu.cn', 'wiki:node:read', 131006, 400],
    ['larksuite.com', 'wiki:wiki:readonly', 99991672, 200],
    ['larksuite.com', 'wiki:wiki:readonly', 131006, 400],
  ] as const)('explains the %s wiki read scope without echoing sensitive data', async (domain, scope, code, status) => {
    const { http, seen } = feishu({ [GET_NODE]: () => json({ code, msg: 'secret' }, status) }, TOKEN, `https://open.${domain}/open-apis`);
    const error = await failure(check(http, WIKI.replace('feishu.cn', domain) + '?secret=copy'));
    expect(error.kind).toBe('forbidden');
    expect(error.message).toContain(scope);
    expect(error.message).toContain('查看');
    expect(error.message).not.toContain('secret');
    expect(seen).toHaveLength(1);
  });

  it('keeps node lookup failures separate from underlying document permission errors', async () => {
    const missing = feishu({ [GET_NODE]: () => json({ code: 131005 }, 400) });
    expect((await failure(check(missing.http, WIKI))).message).toContain('知识库');
    const refused = feishu({
      [GET_NODE]: () => ok({ node }),
      [`GET /docx/v1/documents/${DOC_ID}`]: () => json({ code: 1770032 }, 403),
    });
    const error = await failure(check(refused.http, WIKI));
    expect(error.kind).toBe('forbidden');
    expect(error.message).toContain('docx:document:readonly');
    expect(error.message).not.toContain('wiki:');
  });

  it('does not open text for missing or mismatched document identity at lookup or at read time', async () => {
    for (const document_id of ['other', undefined]) {
      const { http, seen } = feishu({
        [GET_NODE]: () => ok({ node }),
        [`GET /docx/v1/documents/${DOC_ID}`]: () => ok({ document: { document_id, title: '旧位置' } }),
      });
      expect((await failure(check(http, WIKI))).message).toContain('文档');
      expect(await check(http, PAGE)).toBeUndefined();
      await expect(readTool('feishu_read_doc').execute({ page: PAGE }, { http, repo: PAGE })).rejects.toThrow('文档');
      expect(seen.some(request => request.url.pathname.endsWith('/raw_content'))).toBe(false);
    }
  });

  it('opens a shared document from its link, its page id or its bare token', async () => {
    const { http, seen } = feishu(docRoute);
    const link = `https://acme.feishu.cn/docx/${DOC_ID}?from=from_copylink`;
    const url = `https://acme.feishu.cn/docx/${DOC_ID}`;
    expect(await check(http, link)).toEqual({ id: PAGE, name: '文档 · 周报', private: true, url });
    expect((await check(http, PAGE))?.id).toBe(PAGE);
    expect((await check(http, DOC_ID))?.id).toBe(PAGE);
    expect(seen.map(request => request.url.pathname)).toEqual(Array(3).fill(`/open-apis/docx/v1/documents/${DOC_ID}`));
  });

  it('opens a chat the bot is in from its chat id', async () => {
    const { http } = feishu({ 'GET /im/v1/chats/oc_1': () => ok({ name: '周会群' }) });
    expect(await check(http, 'oc_1')).toEqual({ id: 'chat:oc_1', name: '群 · 周会群', private: true, url: '' });
    expect((await check(http, 'chat:oc_1'))?.id).toBe('chat:oc_1');
  });

  it('checks an exact chat AppLink with the same lookup as the bare id', async () => {
    const { http, seen } = feishu({ 'GET /im/v1/chats/oc_1': () => ok({ name: '周会群' }) });
    expect(await check(http, CHAT_LINK)).toEqual({ id: 'chat:oc_1', name: '群 · 周会群', private: true, url: CHAT_LINK });
    expect(seen.map(request => request.url.href)).toEqual(['https://open.feishu.cn/open-apis/im/v1/chats/oc_1']);
  });

  it('skips ambiguous or unsupported AppLinks before any lookup', async () => {
    const { http, seen } = feishu({});
    for (const input of [
      CHAT_LINK + '&openChatId=oc_1', CHAT_LINK + '&openId=ou_1', CHAT_LINK + '#other', CHAT_LINK + '&x=1',
      CHAT_LINK.replace('oc_1', 'oc%5F1'), CHAT_LINK.replace('openChatId', 'encryptedChatId'),
      CHAT_LINK.replace('applink.', 'applink.evil.'), CHAT_LINK.replace('/client/', '/other/../client/'),
      CHAT_LINK.replace('/chat/open', '/chat/invite'), CHAT_LINK.replace('oc_1', 'ou_1'),
    ]) expect(await check(http, input)).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it('does not authorize a different or empty resource from an exact lookup', async () => {
    const { http } = feishu({
      'GET /im/v1/chats/oc_1': () => ok({ chat_id: 'oc_other' }),
      'GET /im/v1/chats/oc_2': () => ok({}),
      [`GET /docx/v1/documents/${DOC_ID}`]: () => ok({ document: { document_id: 'other' } }),
    });
    for (const id of ['chat:oc_1', 'chat:oc_2', PAGE, CHAT_LINK]) expect(await check(http, id)).toBeUndefined();
  });

  it('answers undefined without a request for other links and malformed ids', async () => {
    const { http, seen } = feishu({});
    const inputs = [
      `https://evil.example/docx/${DOC_ID}`,
      `http://acme.feishu.cn/docx/${DOC_ID}`,
      WIKI + '/child', WIKI + 'x', WIKI.slice(0, -1), WIKI.replace('acme.', 'acme%2e'),
      WIKI.replace('acme.', 'user@acme.'), WIKI.replace('.cn/', '.cn:443/'), WIKI.replace('/wiki/', '/other/../wiki/'),
      WIKI.replace('/wiki/', '/other/%2e%2e/wiki/'), WIKI.replace('/wiki/', '/wiki/../docx/'), `wiki:${NODE}`,
      `https://acme.feishu.cn.evil.com/docx/${DOC_ID}`,
      `https://acme.feishu.cn:8999/docx/${DOC_ID}`,
      `https://notfeishu.cn/docx/${DOC_ID}`,
      `https://team..feishu.cn/docx/${DOC_ID}`,
      `https://u:p@acme.feishu.cn/docx/${DOC_ID}`,
      `https://u@acme.feishu.cn/docx/${DOC_ID}`,
      'page:abc',
      'chat:oc_1/../x',
      '周会群',
    ];
    for (const input of inputs) expect(await check(http, input)).toBeUndefined();
    expect(seen).toHaveLength(0);
  });

  it('explains a different deployment without opening it or repeating the pasted link', async () => {
    const { http, seen } = feishu({});
    const error = await failure(check(http, `https://acme.larksuite.com/docx/${DOC_ID}?from=private`));
    expect(error.kind).toBe('invalid');
    expect(error.message).toContain('feishu.cn');
    expect(error.message).not.toContain('private');
    expect(seen).toHaveLength(0);
  });

  it('a document that does not exist is undefined; one the app was not added to says how to add it', async () => {
    const missing = feishu({ [`GET /docx/v1/documents/${DOC_ID}`]: () => json({ code: 1770002, msg: 'not found' }, 400) });
    expect(await check(missing.http, PAGE)).toBeUndefined();
    const refused = feishu({ [`GET /docx/v1/documents/${DOC_ID}`]: () => json({ code: 1770032, msg: 'forbidden' }, 400) });
    const error = await failure(check(refused.http, PAGE));
    expect(error.kind).toBe('forbidden');
    expect(error.message).toContain('添加文档应用');
    const outside = feishu({ 'GET /im/v1/chats/oc_1': () => json({ code: 232011, msg: 'not in chat' }, 400) });
    expect((await failure(check(outside.http, 'oc_1'))).message).toContain('拉进群');
    expect((await failure(check(outside.http, CHAT_LINK))).message).toContain('拉进群');
  });
});

const SEND_ARGS = { chat: 'chat:oc_1', text: '周会改到周三' };
const MARKER = 'dailybot:3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b';
const SINCE = '2026-10-22T12:00:00.000Z';
const AFTER = Date.parse(SINCE) + 1000;

function writeTool(): ConnectorWriteTool {
  const tool = feishuPlugin.writeTools.find(candidate => candidate.name === 'feishu_send_message');
  if (!tool) throw new Error('missing feishu_send_message');
  return tool;
}

/** The connected app's non-secret settings, as the framework hands them to reconcile. */
const APP = { app_id: 'cli_1' };
const appText = (id: string, time: number, text: string, extra: Record<string, unknown> = {}) =>
  message(id, String(time), 'text', { text }, { sender: { id: 'cli_1', id_type: 'app_id', sender_type: 'app' }, ...extra });

describe('feishu send message', () => {
  it('previews the chat and text without any request', () => {
    expect(writeTool().preview(SEND_ARGS)).toEqual({
      target: 'chat:oc_1',
      title: '发送飞书群消息',
      body: '周会改到周三',
      details: ['以应用机器人的身份发送，群里所有人可见'],
    });
    expect(writeTool().description).toContain('相同正文');
  });

  it('sends a text message to the chat id with the marker as uuid and returns the message receipt', async () => {
    const { http, seen } = feishu({ 'POST /im/v1/messages': () => ok({ message_id: 'om_new', chat_id: 'oc_1' }) });
    const receipt = await writeTool().send(SEND_ARGS, { http, repo: 'chat:oc_1', marker: MARKER });
    expect(receipt).toEqual({ id: 'om_new', url: CHAT_LINK });
    expect(seen[0].url.searchParams.get('receive_id_type')).toBe('chat_id');
    expect(seen[0].body).toEqual({
      receive_id: 'oc_1',
      msg_type: 'text',
      content: JSON.stringify({ text: '周会改到周三' }),
      uuid: MARKER,
    });
    expect(MARKER.length).toBeLessThanOrEqual(50);
  });

  it('a 400 refusal is definite, a 5xx or an in-flight duplicate stays uncertain', async () => {
    const send = (status: number, code: number) => {
      const { http } = feishu({ 'POST /im/v1/messages': () => json({ code, msg: 'x' }, status) });
      return failure(writeTool().send(SEND_ARGS, { http, repo: 'chat:oc_1', marker: MARKER }));
    };
    expect((await send(400, 230002)).kind).toBe('forbidden');
    expect((await send(400, 99991663)).kind).toBe('needs_reauth');
    expect((await send(400, 230049)).kind).toBe('uncertain');
    expect((await send(500, 230002)).kind).toBe('uncertain');
    expect((await send(500, 99991400)).kind).toBe('rate_limited');
  });

  it('a 2xx reply without a message id or with an error code is uncertain', async () => {
    for (const reply of [ok({}), { code: 230002, msg: 'Bot is not in the chat' }]) {
      const { http } = feishu({ 'POST /im/v1/messages': () => reply });
      const error = await failure(writeTool().send(SEND_ARGS, { http, repo: 'chat:oc_1', marker: MARKER }));
      expect(error.kind).toBe('uncertain');
    }
  });

  it('reconciles by app sender, exact text and time, reading oldest first from a margin before since', async () => {
    const { http, seen } = feishu({
      'GET /im/v1/messages': () =>
        ok({
          items: [
            appText('om_old', Date.parse(SINCE) - 10 * 60_000, '周会改到周三'),
            message('om_user', String(AFTER), 'text', { text: '周会改到周三' }),
            appText('om_other', AFTER, '别的消息'),
            appText('om_other_bot', AFTER, '周会改到周三', { sender: { id: 'cli_other', id_type: 'app_id', sender_type: 'app' } }),
            appText('om_recalled', AFTER, '周会改到周三', { deleted: true }),
            appText('om_hit', AFTER + 1000, '周会改到周三 '),
          ],
          has_more: false,
        }),
    });
    const found = await writeTool().reconcile(SEND_ARGS, { http, repo: 'chat:oc_1', marker: MARKER, since: SINCE, settings: APP });
    expect(found).toEqual({ id: 'om_hit', url: CHAT_LINK });
    const query = Object.fromEntries(seen[0].url.searchParams);
    expect(query).toMatchObject({ container_id: 'oc_1', sort_type: 'ByCreateTimeAsc', page_size: '50' });
    expect(Number(query.start_time)).toBe((Date.parse(SINCE) - 5 * 60_000) / 1000);
  });

  it('reports absent only when the listing ended, and unknown past the read cap', async () => {
    const context = { repo: 'chat:oc_1', marker: MARKER, since: SINCE, settings: APP };
    const ended = feishu({ 'GET /im/v1/messages': () => ok({ items: [appText('om_1', AFTER, '别的')], has_more: false }) });
    expect(await writeTool().reconcile(SEND_ARGS, { http: ended.http, ...context })).toBe('absent');
    const endless = feishu({
      'GET /im/v1/messages': request => {
        const next = Number(request.url.searchParams.get('page_token') ?? '0') + 1;
        return ok({ items: [appText(`om_${next}`, AFTER, '别的')], has_more: true, page_token: String(next) });
      },
    });
    expect(await writeTool().reconcile(SEND_ARGS, { http: endless.http, ...context })).toBeUndefined();
    // Feishu rewrites <at …> tags, so a missing exact match proves nothing for such a text.
    const mention = { chat: 'chat:oc_1', text: '<at user_id="all">所有人</at> 周会改到周三' };
    expect(await writeTool().reconcile(mention, { http: ended.http, ...context })).toBeUndefined();
    expect(endless.seen.map(request => request.url.searchParams.get('page_token'))).toEqual([null, '1', '2']);
  });

  it('without the connected app id cannot tell its own message from another bot\'s, so it never says absent', async () => {
    const { http, seen } = feishu({ 'GET /im/v1/messages': () => ok({ items: [appText('om_1', AFTER, '周会改到周三')], has_more: false }) });
    expect(await writeTool().reconcile(SEND_ARGS, { http, repo: 'chat:oc_1', marker: MARKER, since: SINCE })).toBeUndefined();
    expect(seen).toHaveLength(0);
  });
});
