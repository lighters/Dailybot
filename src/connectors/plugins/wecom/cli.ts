import {
  asArray,
  asRecord,
  asString,
  ConnectorError,
  type ConnectorProcess,
  type ConnectorResource,
  type ProcessConnectorPlugin,
} from '../../framework/contract.js';
import { wecomAccountTools, WECOM_ACCOUNT_ID } from './account-tools.js';
import { wecomReadTools, wecomWriteTools } from './cli-tools.js';
import { field, readCli, recentSessions, WECOM_LOGIN_HINT } from './shared.js';

const FILE_PAGE_SIZE = 50;
/** Recent files the read tools can open: online docs (`word`) and online sheets. */
const PAGE_TYPES = new Set(['word', 'sheet']);

const SCOPES_HINT = [
  '需要先安装官方企业微信 CLI（npm install -g @wecom/cli，要求本机有 Node.js 18 以上）。',
  'Dailybot 让它把登录保存在自己的数据目录里，不会用到你在别处已经授权的 wecom-cli。',
  '授权后可读取机器人最近的会话、最近查看的在线文档和表格、你的企业微信邮件；发消息每次都要你确认，',
  '且企业微信只允许发给机器人最近有往来的会话。',
].join('');

function chatResource(session: Record<string, unknown>): ConnectorResource {
  const type = asString(session.chat_type) === 'group' ? '群聊' : '单聊';
  return { id: `chat:${asString(session.chat_id)}`, name: `${field(session.chat_name)}（${type}）`, private: true, url: '' };
}

/** Recent files page by page; the CLI pages by cursor, so page n walks the cursors from the start. */
async function recentPages(program: ConnectorProcess, page: number) {
  let cursor = '';
  let data: Record<string, unknown> = {};
  for (let current = 1; current <= page; current++) {
    data = await readCli(program, ['disk', 'files', 'list'], { limit: FILE_PAGE_SIZE, ...(cursor ? { cursor } : {}) });
    cursor = asString(data.next_cursor);
    if (current < page && (data.has_more !== true || !cursor)) return { items: [], hasMore: false };
  }
  const items = asArray(data.files)
    .map(asRecord)
    .filter(file => PAGE_TYPES.has(asString(file.type)) && asString(file.docid))
    .map(file => ({
      id: `page:${asString(file.docid)}`,
      name: field(file.file_name),
      private: true,
      url: asString(file.doc_url),
    }));
  return { items, hasMore: data.has_more === true && Boolean(cursor) };
}

export const wecomCliPlugin: ProcessConnectorPlugin = {
  transport: 'process',
  manifest: {
    id: 'wecom',
    name: '企业微信',
    description: '通过官方企业微信 CLI 读取在线文档、表格和邮件；经你确认后向机器人最近的会话发消息。',
    version: 1,
    auth: {
      kind: 'local_process',
      fields: [{
        key: 'program',
        label: 'wecom-cli 程序路径（可选）',
        placeholder: '/opt/homebrew/bin/wecom-cli',
        sensitive: false,
        required: false,
      }],
      tokenUrl: 'https://github.com/WecomTeam/wecom-cli',
      scopesHint: SCOPES_HINT,
    },
    process: {
      command: 'wecom-cli',
      commandField: 'program',
      stateEnv: ['WECOM_CLI_CONFIG_DIR'],
      // docs/cli-reference.md: --noninteractive skips the method prompt and uses the QR, --no-browser keeps it from
      // opening a browser, --output-qrcode <PATH> writes the QR as a PNG. The CLI itself waits 5 minutes for the scan.
      login: {
        args: ['auth', 'init'],
        qrArgs: qrFile => ['--noninteractive', '--no-browser', '--output-qrcode', qrFile],
      },
    },
    resource: { kind: 'chat', label: '内容' },
  },
  async verify(program) {
    const status = (await program.run(['auth', 'show', '--status'])).stdout.trim();
    if (status === 'unauthorized') throw new ConnectorError('needs_reauth', WECOM_LOGIN_HINT);
    if (status !== 'authorized') {
      throw new ConnectorError('unavailable', '无法确认企业微信 CLI 的授权状态，请确认安装的是官方 wecom-cli');
    }
    // whoami's fields are not documented; read the likely ones and fall back to a fixed name.
    const me = await readCli(program, ['identity', 'whoami']);
    const person = asRecord(me.user ?? me.data ?? me);
    const userid = asString(person.userid);
    const name = asString(person.name);
    return { login: userid || name || '企业微信', ...(name ? { name } : {}) };
  },
  async listResources(program, page) {
    const files = await recentPages(program, page);
    if (page > 1) return files;
    const chats = (await recentSessions(program)).filter(session => asString(session.chat_id)).map(chatResource);
    const mailbox: ConnectorResource = { id: 'mailbox:me', name: '我的企业微信邮箱', private: true, url: '' };
    const account: ConnectorResource = { id: WECOM_ACCOUNT_ID, name: '我的会议、日程与通讯录', private: true, url: '' };
    return { items: [...chats, mailbox, account, ...files.items], hasMore: files.hasMore };
  },
  readTools: [...wecomReadTools, ...wecomAccountTools],
  writeTools: wecomWriteTools,
};
