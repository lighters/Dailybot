import { Type } from '@earendil-works/pi-ai';
import {
  asArray,
  asRecord,
  asString,
  ConnectorError,
  CONNECTOR_BODY_CHARACTERS,
  type ConnectorReceipt,
  type ConnectorWriteTool,
} from '../../framework/contract.js';
import { CHAT_PARAMETER, chatId, feishuData } from './shared.js';

const NO_RECEIPT = '已发送，但没有收到可用的回执，需要核对';
/** im/v1/messages lists at most 50 per page; reconcile reads at most RECONCILE_PAGES of them. */
const RECONCILE_PAGE_SIZE = 50;
const RECONCILE_PAGES = 3;
// `since` is our clock, create_time is Feishu's: a margin keeps a host running ahead from missing its own message.
const CLOCK_SKEW_MS = 5 * 60_000;
const REWRITTEN = /<at\b/iu;

/** Opens the chat in the Feishu client; the API gives no link to a single message. */
function chatLink(id: string): string {
  return `https://applink.feishu.cn/client/chat/open?openChatId=${encodeURIComponent(id)}`;
}

function receipt(chat: string, message: Record<string, unknown>): ConnectorReceipt {
  const id = asString(message.message_id);
  if (!id) throw new ConnectorError('uncertain', NO_RECEIPT);
  return { id, url: chatLink(chat) };
}

// Feishu may trim surrounding whitespace, so the read-back is compared trimmed. The message list gives an app
// sender's id as its app_id (sender.id_type app_id), so another bot in the group is never taken for this app.
function sameText(message: Record<string, unknown>, text: string, appId: string): boolean {
  if (message.msg_type !== 'text' || message.deleted === true) return false;
  const sender = asRecord(message.sender);
  if (asString(sender.sender_type) !== 'app' || asString(sender.id) !== appId) return false;
  try {
    return asString(asRecord(JSON.parse(asString(asRecord(message.body).content))).text).trim() === text.trim();
  } catch {
    return false;
  }
}

const SEND_MESSAGE = Type.Object({
  chat: CHAT_PARAMETER,
  text: Type.String({ minLength: 1, maxLength: CONNECTOR_BODY_CHARACTERS, description: '要发到群里的纯文本消息' }),
});

const sendMessage: ConnectorWriteTool<typeof SEND_MESSAGE> = {
  name: 'feishu_send_message',
  label: '发送飞书群消息',
  description:
    '以应用机器人的身份向已授权的飞书群发送一条纯文本消息，群里所有人可见。不会直接发送：先生成确认卡，用户确认后才发送。' +
    '结果不确定时只按“本应用发出、正文相同、时间在发送之后”读回核对，不会重发；同一时段本应用另发过一条相同正文时可能被认作这一条',
  effect: 'external_send',
  resource: 'chat',
  editable: 'text',
  parameters: SEND_MESSAGE,
  preview(args) {
    return {
      target: args.chat,
      title: '发送飞书群消息',
      body: args.text,
      details: ['以应用机器人的身份发送，群里所有人可见'],
    };
  },
  async send(args, { http, repo, marker }) {
    const id = chatId(repo);
    // uuid makes Feishu accept this request at most once within an hour; it is not a reason to resend.
    const body = { receive_id: id, msg_type: 'text', content: JSON.stringify({ text: args.text }), uuid: marker };
    const sent = asRecord(await http.sendJson('POST', '/im/v1/messages', body, { receive_id_type: 'chat_id' }));
    // Feishu states refusals with HTTP 400 (classified by errorKind); a 2xx carrying an error code is not a clear
    // "not sent", so it is read back like any other unclear outcome.
    if (sent.code !== 0) throw new ConnectorError('uncertain', NO_RECEIPT);
    return receipt(id, asRecord(sent.data));
  },
  async reconcile(args, { http, repo, since, settings }) {
    const id = chatId(repo);
    // Without the connected app id our message cannot be told from another bot's, so nothing can be proved.
    const appId = settings?.app_id;
    if (!appId) return undefined;
    // The marker cannot be hidden in a chat message, so the match is by this app as sender, exact text and time.
    const after = Date.parse(since) - CLOCK_SKEW_MS;
    let pageToken: string | undefined;
    for (let page = 1; page <= RECONCILE_PAGES; page++) {
      const data = feishuData(
        await http.getJson('/im/v1/messages', {
          container_id_type: 'chat',
          container_id: id,
          sort_type: 'ByCreateTimeAsc',
          start_time: Math.floor(after / 1000),
          page_size: RECONCILE_PAGE_SIZE,
          page_token: pageToken,
        })
      );
      const found = asArray(data.items)
        .map(asRecord)
        .find(message => Number(asString(message.create_time)) >= after && sameText(message, args.text, appId));
      if (found) return receipt(id, found);
      pageToken = asString(data.page_token);
      // Feishu rewrites <at …> tags when it stores a message, so no exact match there proves nothing.
      if (data.has_more !== true) return REWRITTEN.test(args.text) ? undefined : 'absent';
      if (!pageToken) return undefined;
    }
    return undefined;
  },
};

export const feishuWriteTools = [sendMessage];
