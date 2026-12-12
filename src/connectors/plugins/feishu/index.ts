import { feishuChatLink, feishuLink } from '../../../contracts/work-link.js';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  ConnectorError,
  type ConnectorHttp,
  type ConnectorPlugin,
  type ConnectorResource,
} from '../../framework/contract.js';
import { deployment, DOMAINS, FEISHU, serviceLink } from './domains.js';
import { feishuReadTools } from './read-tools.js';
import {
  CHAT_PREFIX,
  chatId,
  documentMetadata,
  feishuBody,
  feishuData,
  feishuErrorKind,
  isResourceId,
  PAGE_PREFIX,
} from './shared.js';
import { feishuWriteTools } from './write-tools.js';

/** im/v1/chats allows at most 100 per page. */
const CHAT_PAGE_SIZE = 100;
/** bot/v3/info: 2 means the app is enabled in the tenant. */
const BOT_ENABLED = 2;
const WIKI_PREFIX = 'wiki:';

const SCOPES_HINT = [
  '选择团队使用的服务域，在对应的开发者后台创建企业自建应用，复制 App ID 和 App Secret。',
  '启用机器人，按需开通 im:chat:readonly（查看群）、im:message:readonly 和 im:message.group_msg（读取群消息）、',
  'docx:document:readonly（读取新版文档）、drive:drive:readonly（列出云空间文档）。',
  '如需核对知识库链接，飞书还需开通 wiki:node:read，Lark 还需开通 wiki:wiki:readonly。',
  '经你确认后往群里发消息还需 im:message:send_as_bot。发布版本后，把机器人拉进群，为文档添加本应用。',
].join('');

const DISABLED = '应用尚未在企业内启用或已被停用，请在管理后台启用后再连接';
const CHAT_REFUSED = '机器人不在这个群里，或应用缺少 im:chat:readonly 权限。请先把应用的机器人拉进群';
const DOC_REFUSED = [
  '应用打不开这篇文档。请在文档右上角“…→ 更多 → 添加文档应用”里加入本应用，',
  '并确认应用已开通 docx:document:readonly',
].join('');
const BAD_SECRET = 'App ID 或 App Secret 不正确，或应用已停用。请核对服务域和应用凭据后重新填写';

function chatResource(value: unknown): ConnectorResource {
  const chat = asRecord(value);
  const id = asString(chat.chat_id);
  return { id: `${CHAT_PREFIX}${id}`, name: `群 · ${asString(chat.name) || id}`, private: true, url: '' };
}

// The root of the app's own cloud space: no paging there, and only new-style documents can be read as text.
async function rootDocuments(http: ConnectorHttp): Promise<ConnectorResource[]> {
  const domain = deployment(http);
  const data = feishuData(await http.getJson('/drive/v1/files'));
  return asArray(data.files).map(asRecord).flatMap(file => {
    const id = `${PAGE_PREFIX}${asString(file.token)}`;
    if (file.type !== 'docx' || !isResourceId(id)) return [];
    const link = feishuLink(asString(file.url));
    const url = link?.domain === domain.value && link.resource === id ? link.url : '';
    return [{ id, name: `文档 · ${asString(file.name)}`, private: true, url }];
  });
}

interface Pasted {
  id: string;
  url: string;
}

/** Only a full link can identify a wiki node. Stored page and chat ids never trigger a wiki lookup. */
function pasted(http: ConnectorHttp, input: string): Pasted | undefined {
  const link = feishuChatLink(input) ?? feishuLink(input);
  if (link) {
    const domain = deployment(http);
    if (link.domain !== domain.value) throw new ConnectorError('invalid', `当前连接的是${domain.label}，请粘贴该服务域的群或文档链接`);
    return { id: link.resource, url: link.url };
  }
  const qualified = input.startsWith(CHAT_PREFIX) || input.startsWith(PAGE_PREFIX);
  const id = qualified ? input : `${input.startsWith('oc_') ? CHAT_PREFIX : PAGE_PREFIX}${input}`;
  return isResourceId(id) ? { id, url: '' } : undefined;
}

/** get_node defaults to a wiki node token. Check the original node before looking up its document. */
async function wikiPage(http: ConnectorHttp, token: string): Promise<string> {
  let node: Record<string, unknown>;
  try {
    node = asRecord(feishuData(await http.getJson('/wiki/v2/spaces/get_node', { token })).node);
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    if (error.kind === 'not_found') throw new ConnectorError('not_found', '找不到知识库节点，请重新复制新版文档链接');
    if (error.kind !== 'forbidden') throw error;
    const help = deployment(http) === FEISHU
      ? '请开通 wiki:node:read 并发布新版飞书应用，在该文档的“更多 → 添加文档应用”中授予查看权限。'
      : '请开通 wiki:wiki:readonly 并发布新版 Lark 应用，确认应用已加入知识空间且能查看该节点。';
    throw new ConnectorError('forbidden', help + '也可直接粘贴已共享给应用的原文档 /docx/ 链接');
  }
  if (node.node_type === 'shortcut') throw new ConnectorError('invalid', '暂不支持知识库快捷方式，请打开原文档后复制链接');
  const origin = node.origin_node_token;
  if (node.node_type !== 'origin' || node.node_token !== token || (origin !== undefined && origin !== '' && origin !== token)) {
    throw new ConnectorError('invalid', '无法核对原知识库节点，请重新复制原文档链接');
  }
  if (node.obj_type !== 'docx') throw new ConnectorError('invalid', '目前仅支持知识库中的新版文档，请粘贴新版文档链接');
  const id = `${PAGE_PREFIX}${asString(node.obj_token)}`;
  if (typeof node.obj_token !== 'string' || !isResourceId(id)) {
    throw new ConnectorError('invalid', '无法核对知识库中的文档 ID，请重新复制原文档链接');
  }
  return id;
}

// Opening the chat or document is the access check: it fails for a chat the bot is not in or a document the app
// was not added to, and those refusals carry the readable reason from shared.ts.
async function openPasted(http: ConnectorHttp, { id, url }: Pasted): Promise<ConnectorResource | undefined> {
  if (id.startsWith(CHAT_PREFIX)) {
    const token = chatId(id);
    const chat = feishuData(await http.getJson(`/im/v1/chats/${encodeURIComponent(token)}`));
    // The group detail API normally omits chat_id. Never grant an empty or conflicting reply.
    if (!Object.keys(chat).length || (chat.chat_id !== undefined && chat.chat_id !== token)) return undefined;
    return { ...chatResource({ ...chat, chat_id: token }), url };
  }
  const { token, document } = await documentMetadata(http, id);
  return { id, name: `文档 · ${asString(document.title) || token}`, private: true, url };
}

/** Feishu pages by cursor, the framework by number: page n walks the cursor from the start. */
async function chatPage(http: ConnectorHttp, page: number): Promise<{ items: ConnectorResource[]; hasMore: boolean }> {
  let token: string | undefined;
  for (let current = 1; ; current++) {
    const query = { page_size: CHAT_PAGE_SIZE, sort_type: 'ByCreateTimeAsc', page_token: token };
    const data = feishuData(await http.getJson('/im/v1/chats', query));
    const hasMore = data.has_more === true && asString(data.page_token) !== '';
    if (current === page) {
      const items = asArray(data.items).map(chatResource).filter(item => isResourceId(item.id));
      return { items, hasMore };
    }
    if (!hasMore) return { items: [], hasMore: false };
    token = asString(data.page_token);
  }
}

export const feishuPlugin: ConnectorPlugin = {
  manifest: {
    id: 'feishu',
    name: FEISHU.name,
    description: '读取已授权的飞书或 Lark 群消息、群信息和新版文档。经你确认后，机器人可向群里发消息。',
    version: 1,
    apiBase: FEISHU.apiBase,
    domains: DOMAINS,
    errorKind: feishuErrorKind,
    auth: {
      kind: 'app_credentials',
      fields: [
        {
          key: 'domain', label: '服务域', sensitive: false, required: true, defaultValue: FEISHU.value,
          options: DOMAINS.map(({ value, label, tokenUrl }) => ({ value, label, tokenUrl })),
        },
        { key: 'app_id', label: 'App ID', placeholder: 'cli_…', sensitive: false, required: true },
        { key: 'app_secret', label: 'App Secret', placeholder: '在应用的凭证与基础信息中复制', sensitive: true, required: true },
      ],
      tokenField: 'app_secret',
      placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      tokenUrl: FEISHU.tokenUrl,
      scopesHint: SCOPES_HINT,
      async exchange(fields, http) {
        const credentials = { app_id: fields.app_id, app_secret: fields.app_secret };
        try {
          const body = feishuBody(await http.sendJson('POST', '/auth/v3/tenant_access_token/internal', credentials));
          return { token: asString(body.tenant_access_token), expiresInSeconds: asNumber(body.expire) ?? 0 };
        } catch (error) {
          if (error instanceof ConnectorError && error.kind === 'needs_reauth') throw new ConnectorError('needs_reauth', BAD_SECRET);
          throw error;
        }
      },
    },
    resource: { kind: 'chat', label: '群或文档', exactLookup: true, pasteHint: '粘贴新版文档、知识库链接、文档 ID 或群 ID' },
  },

  async verify(http) {
    const domain = deployment(http);
    const bot = asRecord(feishuBody(await http.getJson('/bot/v3/info')).bot);
    if (asNumber(bot.activate_status) !== BOT_ENABLED) throw new ConnectorError('forbidden', DISABLED);
    const login = typeof bot.open_id === 'string' ? bot.open_id.trim() : '';
    if (!login) throw new ConnectorError('invalid', '没有获取到机器人身份，请核对应用配置');
    const avatar = serviceLink(asString(bot.avatar_url));
    return {
      login,
      // Keep Feishu's original "feishu:" namespace disjoint from Lark, even for arbitrary legacy logins.
      ...(domain === FEISHU ? {} : { principalKey: `feishu@${domain.value}:${login}` }),
      name: asString(bot.app_name) || undefined,
      ...(avatar?.domain === domain ? { avatarUrl: avatar.url.href } : {}),
    };
  },

  async listResources(http, page) {
    if (page !== 1) return chatPage(http, page);
    // Group and drive scopes are independent. A cold connection exchanges its token on the first call.
    const warnings: string[] = [];
    const chats = await chatPage(http, page).catch(error => {
      if (!(error instanceof ConnectorError) || error.kind !== 'forbidden') throw error;
      warnings.push('无法列出群，请确认机器人已启用并开通 im:chat:readonly 权限。');
      return { items: [], hasMore: false };
    });
    const documents = await rootDocuments(http).catch(error => {
      if (!(error instanceof ConnectorError) || (error.kind !== 'forbidden' && error.kind !== 'invalid')) throw error;
      warnings.push('无法列出云空间文档，请检查 drive:drive:readonly 权限。也可粘贴已共享给应用的新版文档链接。');
      return [];
    });
    return { items: [...documents, ...chats.items], hasMore: chats.hasMore, ...(warnings.length ? { warnings } : {}) };
  },

  async checkResource(http, input) {
    const target = pasted(http, input);
    if (!target) return undefined;
    const wiki = target.id.startsWith(WIKI_PREFIX);
    const id = wiki ? await wikiPage(http, target.id.slice(WIKI_PREFIX.length)) : target.id;
    try {
      return await openPasted(http, { id, url: target.url });
    } catch (error) {
      if (!(error instanceof ConnectorError) || (error.kind !== 'not_found' && error.kind !== 'forbidden')) throw error;
      if (error.kind === 'not_found' && wiki) throw new ConnectorError('not_found', '无法核对知识库中的原文档，请重新复制链接');
      if (error.kind === 'not_found') return undefined;
      // A refused HTTP reply only says "forbidden"; here it is known what was refused and how to fix it.
      throw new ConnectorError('forbidden', id.startsWith(CHAT_PREFIX) ? CHAT_REFUSED : DOC_REFUSED);
    }
  },

  readTools: feishuReadTools,
  writeTools: feishuWriteTools,
};
