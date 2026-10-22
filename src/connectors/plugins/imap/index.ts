import type { ConnectorResource, ImapConnectorPlugin } from '../../framework/contract.js';
import { decodeMailboxName, encodeMailboxName } from './encoding.js';
import { pollMail, recentMail } from './poll.js';
import { parseResponses } from './protocol.js';
import { imapReadTools } from './read-tools.js';

const FOLDER_PAGE_SIZE = 50;
const INBOX = 'INBOX';

const SCOPES_HINT = [
  '只读：Dailybot 只列文件夹、搜索和读取邮件，不会发信、删除、移动或标记已读。',
  '服务器、端口和密码因邮箱而异：QQ 邮箱 imap.qq.com、163 邮箱 imap.163.com、Gmail imap.gmail.com、',
  '腾讯企业邮箱 imap.exmail.qq.com，端口都是 993（SSL）。',
  '密码请填邮箱为第三方客户端生成的授权码或应用专用密码，不要填网页登录密码；',
  'QQ、163 需先在网页版设置里开启 IMAP 服务并生成授权码，Gmail 需开启两步验证后创建应用专用密码。',
].join('');

/** `* LIST (\flags) "/" name`: selectable folders only, named as the user reads them. */
function folders(raw: Buffer): ConnectorResource[] {
  const items: ConnectorResource[] = [];
  for (const response of parseResponses(raw)) {
    const [verb, attributes, , name] = response;
    if (typeof verb !== 'string' || verb.toUpperCase() !== 'LIST' || typeof name !== 'string') continue;
    const flags = Array.isArray(attributes) ? attributes.map(flag => String(flag).toLowerCase()) : [];
    if (flags.includes('\\noselect') || flags.includes('\\nonexistent')) continue;
    const readable = decodeMailboxName(name);
    // A name that would not be sent back byte for byte cannot be opened again by its readable form.
    if (encodeMailboxName(readable) !== name) continue;
    const inbox = readable.toUpperCase() === INBOX;
    items.push({ id: inbox ? INBOX : readable, name: inbox ? '收件箱' : readable, private: true, url: '' });
  }
  return items;
}

export const imapPlugin: ImapConnectorPlugin = {
  transport: 'imap',
  manifest: {
    id: 'imap',
    name: '邮箱（IMAP）',
    description: '用 IMAP 只读访问你的邮箱：列出文件夹、按条件搜索邮件、读取邮件正文。',
    version: 1,
    auth: {
      kind: 'token',
      fields: [
        { key: 'host', label: 'IMAP 服务器', placeholder: 'imap.qq.com', sensitive: false, required: true },
        { key: 'port', label: '端口', placeholder: '993', sensitive: false, required: true },
        { key: 'user', label: '邮箱账号', placeholder: 'name@qq.com', sensitive: false, required: true },
        { key: 'password', label: '授权码或应用专用密码', placeholder: '不是网页登录密码', sensitive: true, required: true },
      ],
      tokenField: 'password',
      tokenUrl: 'https://myaccount.google.com/apppasswords',
      scopesHint: SCOPES_HINT,
    },
    imap: { hostField: 'host', portField: 'port', userField: 'user' },
    resource: { kind: 'mailbox', label: '邮箱文件夹' },
  },
  async verify(imap) {
    // A login the server accepted, plus a folder listing, shows the mailbox is readable. IMAP cannot name the
    // account, so the framework sets the login to the account and host typed in the form.
    await imap.command(['LIST "" ""']);
    return { login: '' };
  },
  async listResources(imap, page) {
    const all = folders(await imap.command(['LIST "" "*"']));
    const start = (Math.max(1, page) - 1) * FOLDER_PAGE_SIZE;
    return { items: all.slice(start, start + FOLDER_PAGE_SIZE), hasMore: all.length > start + FOLDER_PAGE_SIZE };
  },
  readTools: imapReadTools,
  writeTools: [],
  mail: { poll: pollMail, recent: recentMail },
};
