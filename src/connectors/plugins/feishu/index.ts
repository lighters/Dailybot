import { feishuChatLink } from '../../../contracts/work-link.js';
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
import { deployment, documentLink, DOMAINS, FEISHU, serviceLink } from './domains.js';
import { feishuReadTools } from './read-tools.js';
import {
  CHAT_PREFIX,
  chatId,
  documentId,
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

const SCOPES_HINT = [
  '选择团队使用的服务域，在对应的开发者后台创建企业自建应用，复制 App ID 和 App Secret。',
  '启用机器人，按需开通 im:chat:readonly（查看群）、im:message:readonly 和 im:message.group_msg（读取群消息）、',
  'docx:document:readonly（读取新版文档）、drive:drive:readonly（列出云空间文档）。',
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
    const link = documentLink(asString(file.url));
    const url = link && link.domain === domain && link.token === file.token ? link.url : '';
    return [{ id, name: `文档 · ${asString(file.name)}`, private: true, url }];
  });
}

interface Pasted {
  id: string;
  url: string;
}

/** A docx or group receipt link, a `page:` / `chat:` id, a bare docx token or a bare `oc_` chat id. */
function pasted(http: ConnectorHttp, input: string): Pasted | undefined {
  const chat = feishuChatLink(input);
  if (chat) {
    const domain = deployment(http);
    if (chat.domain !== domain.value) throw new ConnectorError('invalid', `当前连接的是${domain.label}，请粘贴该服务域的群链接`);
    return { id: chat.resource, url: chat.url };
  }
  const link = documentLink(input);
  if (link) {
    const domain = deployment(http);
    if (link.domain !== domain) throw new ConnectorError('invalid', `当前连接的是${domain.label}，请粘贴该服务域的文档链接`);
    return { id: `${PAGE_PREFIX}${link.token}`, url: link.url };
  }
  const qualified = input.startsWith(CHAT_PREFIX) || input.startsWith(PAGE_PREFIX);
  const id = qualified ? input : `${input.startsWith('oc_') ? CHAT_PREFIX : PAGE_PREFIX}${input}`;
  return isResourceId(id) ? { id, url: '' } : undefined;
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
  const token = documentId(id);
  const data = feishuData(await http.getJson(`/docx/v1/documents/${encodeURIComponent(token)}`));
  const doc = asRecord(data.document);
  if (!Object.keys(doc).length || (doc.document_id !== undefined && doc.document_id !== token)) return undefined;
  return { id, name: `文档 · ${asString(doc.title) || token}`, private: true, url };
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
    resource: { kind: 'chat', label: '群或文档', exactLookup: true, pasteHint: '粘贴新版文档链接、文档 ID 或群 ID' },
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
    try {
      return await openPasted(http, target);
    } catch (error) {
      if (!(error instanceof ConnectorError) || (error.kind !== 'not_found' && error.kind !== 'forbidden')) throw error;
      if (error.kind === 'not_found') return undefined;
      // A refused HTTP reply only says "forbidden"; here it is known what was refused and how to fix it.
      throw new ConnectorError('forbidden', target.id.startsWith(CHAT_PREFIX) ? CHAT_REFUSED : DOC_REFUSED);
    }
  },

  readTools: feishuReadTools,
  writeTools: feishuWriteTools,
};
