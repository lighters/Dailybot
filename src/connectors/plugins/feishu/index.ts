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
import { feishuReadTools } from './read-tools.js';
import { CHAT_PREFIX, feishuBody, feishuData, feishuErrorKind, PAGE_PREFIX } from './shared.js';
import { feishuWriteTools } from './write-tools.js';

/** im/v1/chats allows at most 100 per page. */
const CHAT_PAGE_SIZE = 100;
/** bot/v3/info: 2 means the app is enabled in the tenant. */
const BOT_ENABLED = 2;

const SCOPES_HINT = [
  '在飞书开发者后台创建企业自建应用，复制“凭证与基础信息”里的 App ID 和 App Secret；',
  '在“添加应用能力”里启用机器人，在“权限管理”里开通：',
  'im:chat:readonly（获取群信息）、im:message:readonly 与 im:message.group_msg（读取群里的全部消息）、',
  'docx:document:readonly（读取新版文档）、drive:drive:readonly（列出应用云空间里的文档）；',
  '要让助手经你确认后往群里发消息，再开通 im:message:send_as_bot。然后创建版本并发布。',
  '把机器人拉进要用的群；要读的文档请在文档右上角“…→ 更多 → 添加文档应用”里加入本应用。',
].join('');

const DISABLED = '飞书应用尚未在企业内启用或已被停用，请在飞书管理后台启用后再连接';
const BAD_SECRET = 'App ID 或 App Secret 不正确，或应用已停用，请核对后重新填写';

function chatResource(value: unknown): ConnectorResource {
  const chat = asRecord(value);
  const id = asString(chat.chat_id);
  return { id: `${CHAT_PREFIX}${id}`, name: `群 · ${asString(chat.name) || id}`, private: true, url: '' };
}

// The root of the app's own cloud space: no paging there, and only new-style documents can be read as text.
async function rootDocuments(http: ConnectorHttp): Promise<ConnectorResource[]> {
  let data: Record<string, unknown>;
  try {
    data = feishuData(await http.getJson('/drive/v1/files'));
  } catch (error) {
    // Documents are optional: without the drive scope the chats must still be grantable.
    if (error instanceof ConnectorError && (error.kind === 'forbidden' || error.kind === 'invalid')) return [];
    throw error;
  }
  return asArray(data.files)
    .map(asRecord)
    .filter(file => file.type === 'docx')
    .map(file => ({
      id: `${PAGE_PREFIX}${asString(file.token)}`,
      name: `文档 · ${asString(file.name)}`,
      private: true,
      url: asString(file.url),
    }));
}

/** Feishu pages by cursor, the framework by number: page n walks the cursor from the start. */
async function chatPage(http: ConnectorHttp, page: number): Promise<{ items: ConnectorResource[]; hasMore: boolean }> {
  let token: string | undefined;
  for (let current = 1; ; current++) {
    const query = { page_size: CHAT_PAGE_SIZE, sort_type: 'ByCreateTimeAsc', page_token: token };
    const data = feishuData(await http.getJson('/im/v1/chats', query));
    const hasMore = data.has_more === true && asString(data.page_token) !== '';
    if (current === page) {
      const items = asArray(data.items).filter(value => asString(asRecord(value).chat_id) !== '');
      return { items: items.map(chatResource), hasMore };
    }
    if (!hasMore) return { items: [], hasMore: false };
    token = asString(data.page_token);
  }
}

export const feishuPlugin: ConnectorPlugin = {
  manifest: {
    id: 'feishu',
    name: '飞书',
    description: '读取已授权飞书群的消息和群信息、已授权的新版文档；经你确认后以机器人身份往群里发消息',
    version: 1,
    apiBase: 'https://open.feishu.cn/open-apis',
    errorKind: feishuErrorKind,
    auth: {
      kind: 'app_credentials',
      fields: [
        { key: 'app_id', label: 'App ID', placeholder: 'cli_…', sensitive: false, required: true },
        { key: 'app_secret', label: 'App Secret', placeholder: '在应用的凭证与基础信息中复制', sensitive: true, required: true },
      ],
      tokenField: 'app_secret',
      placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      tokenUrl: 'https://open.feishu.cn/app',
      scopesHint: SCOPES_HINT,
      async exchange(fields, http) {
        const body = asRecord(
          await http.sendJson('POST', '/auth/v3/tenant_access_token/internal', {
            app_id: fields.app_id,
            app_secret: fields.app_secret,
          })
        );
        if (asNumber(body.code) !== 0) throw new ConnectorError('needs_reauth', BAD_SECRET);
        return { token: asString(body.tenant_access_token), expiresInSeconds: asNumber(body.expire) ?? 0 };
      },
    },
    resource: { kind: 'chat', label: '群或文档' },
  },

  async verify(http) {
    const bot = asRecord(feishuBody(await http.getJson('/bot/v3/info')).bot);
    if (asNumber(bot.activate_status) !== BOT_ENABLED) throw new ConnectorError('forbidden', DISABLED);
    const avatarUrl = asString(bot.avatar_url);
    return {
      login: asString(bot.open_id),
      name: asString(bot.app_name) || undefined,
      ...(avatarUrl ? { avatarUrl } : {}),
    };
  },

  async listResources(http, page) {
    const chats = await chatPage(http, page);
    if (page !== 1) return chats;
    return { items: [...(await rootDocuments(http)), ...chats.items], hasMore: chats.hasMore };
  },

  readTools: feishuReadTools,
  writeTools: feishuWriteTools,
};
