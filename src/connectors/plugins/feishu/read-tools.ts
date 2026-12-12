import { Type } from '@earendil-works/pi-ai';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  clip,
  ConnectorError,
  CONNECTOR_LIST_LIMIT,
  type ConnectorReadTool,
} from '../../framework/contract.js';
import { CHAT_PARAMETER, chatId, documentId, feishuData, PAGE_PARAMETER } from './shared.js';

const DEFAULT_MESSAGE_COUNT = 20;
const RECALLED = '[已撤回]';

const GET_CHAT = Type.Object({ chat: CHAT_PARAMETER });

const getChat: ConnectorReadTool<typeof GET_CHAT> = {
  name: 'feishu_get_chat',
  label: '查看飞书群',
  description: '查看一个已授权飞书或 Lark 群的名称、简介、人数和状态',
  effect: 'read',
  resource: 'chat',
  parameters: GET_CHAT,
  async execute(args, { http, repo }) {
    const chat = feishuData(await http.getJson(`/im/v1/chats/${encodeURIComponent(chatId(repo))}`));
    const [description, cut] = clip(asString(chat.description));
    const item = {
      chat: repo,
      name: asString(chat.name),
      description,
      // Feishu returns the count as a string.
      memberCount: Number(asString(chat.user_count)) || 0,
      external: chat.external === true,
      status: asString(chat.chat_status),
    };
    return { items: [item], urls: [], truncated: cut };
  },
};

// Rich text arrives as paragraphs of inline elements; text, links and mentions carry readable words.
function postText(content: Record<string, unknown>): string {
  const lines = asArray(content.content).map(paragraph =>
    asArray(paragraph)
      .map(value => {
        const element = asRecord(value);
        if (element.tag === 'at') return `@${asString(element.user_name)}`;
        return asString(element.text);
      })
      .join('')
  );
  const title = asString(content.title);
  return [title, ...lines].filter(Boolean).join('\n');
}

function messageText(type: string, raw: string): string | undefined {
  let content: Record<string, unknown>;
  try {
    content = asRecord(JSON.parse(raw));
  } catch {
    return;
  }
  if (type === 'text') return asString(content.text);
  if (type === 'post') return postText(content);
}

function startSeconds(since: string | undefined): number | undefined {
  if (since === undefined) return undefined;
  const time = Date.parse(since);
  if (!Number.isFinite(time)) throw new ConnectorError('invalid', 'since 应为 ISO 8601 时间，例如 2026-10-01T00:00:00Z');
  return Math.floor(time / 1000);
}

const READ_MESSAGES = Type.Object({
  chat: CHAT_PARAMETER,
  since: Type.Optional(Type.String({ description: '只看这个时间之后的消息，ISO 8601，例如 2026-10-01T00:00:00+08:00' })),
  limit: Type.Optional(
    Type.Integer({ minimum: 1, maximum: CONNECTOR_LIST_LIMIT, description: `最多返回几条最新消息，默认 ${DEFAULT_MESSAGE_COUNT}` })
  ),
});

const readMessages: ConnectorReadTool<typeof READ_MESSAGES> = {
  name: 'feishu_read_messages',
  label: '读取飞书群消息',
  description:
    '读取已授权飞书或 Lark 群最近的消息（按时间先后），返回时间、发送方类型、消息类型和文字。图片、文件等只给类型。' +
    '话题群只返回每个话题的首条消息',
  effect: 'read',
  resource: 'chat',
  parameters: READ_MESSAGES,
  async execute(args, { http, repo }) {
    const id = chatId(repo);
    const start = startSeconds(args.since);
    const limit = Math.min(Math.max(Math.trunc(args.limit ?? DEFAULT_MESSAGE_COUNT), 1), CONNECTOR_LIST_LIMIT);
    // Newest first so the latest are kept, one extra to know whether more existed; reversed to reading order.
    const data = feishuData(
      await http.getJson('/im/v1/messages', {
        container_id_type: 'chat',
        container_id: id,
        sort_type: 'ByCreateTimeDesc',
        page_size: limit + 1,
        start_time: start,
      })
    );
    const all = asArray(data.items);
    let truncated = all.length > limit;
    let partial = data.has_more === true;
    const items = all.slice(0, limit).reverse().map(value => {
      const message = asRecord(value);
      const type = asString(message.msg_type);
      const body = message.deleted === true ? undefined : messageText(type, asString(asRecord(message.body).content));
      partial ||= !body?.trim();
      const [text, cut] = message.deleted === true ? [RECALLED, false] : clip(body ?? `[${type}]`);
      truncated ||= cut;
      const created = asNumber(Number(asString(message.create_time)));
      return {
        id: asString(message.message_id),
        time: created === undefined ? '' : new Date(created).toISOString(),
        sender: asString(asRecord(message.sender).sender_type),
        type,
        text,
      };
    });
    return { items, urls: [], truncated, ...(partial ? { coverage: { partial } } : {}) };
  },
};

const READ_DOC = Type.Object({ page: PAGE_PARAMETER });

const readDoc: ConnectorReadTool<typeof READ_DOC> = {
  name: 'feishu_read_doc',
  label: '读取飞书文档',
  description: '读取一篇已授权飞书或 Lark 新版文档（docx）的标题、版本号和纯文本内容。正文过长会截断',
  effect: 'read',
  resource: 'page',
  parameters: READ_DOC,
  async execute(_args, { http, repo }) {
    const path = `/docx/v1/documents/${encodeURIComponent(documentId(repo))}`;
    const document = asRecord(feishuData(await http.getJson(path)).document);
    const raw = feishuData(await http.getJson(`${path}/raw_content`, { lang: 0 }));
    const [text, truncated] = clip(asString(raw.content));
    const item = { page: repo, title: asString(document.title), revision: asNumber(document.revision_id), text };
    return { items: [item], urls: [], truncated };
  },
};

export const feishuReadTools = [getChat, readMessages, readDoc];
