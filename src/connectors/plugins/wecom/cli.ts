import { createHash } from 'node:crypto';
import {
  asArray,
  asRecord,
  asString,
  ConnectorError,
  type ConnectorProcess,
  type ConnectorResource,
  type ProcessConnectorPlugin,
} from '../../framework/contract.js';
import { wecomAccountResources, wecomAccountTools } from './account-tools.js';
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
    const checked = await program.run(['auth', 'show', '--status']);
    if (checked.exitCode !== 0) throw new ConnectorError('unavailable', '无法检查企业微信授权，请稍后重新连接');
    const status = checked.stdout.trim();
    if (status === 'unauthorized') throw new ConnectorError('needs_reauth', WECOM_LOGIN_HINT);
    if (status !== 'authorized') {
      throw new ConnectorError('unavailable', '无法确认企业微信 CLI 的授权状态，请确认安装的是官方 wecom-cli');
    }
    const me = await readCli(program, ['identity', 'whoami']);
    const person = asRecord(me.user ?? me.data ?? me);
    const context = asString(me.extra_identity_context);
    const identity = /^授权真人用户身份：[^\n]*\r?\n名字：[ \t]*([^\n]+)\r?\nID：[ \t]*(\S+)[ \t]*$/mu.exec(context);
    const robot = /^机器人身份：[^\n]*\r?\n名字：[ \t]*([^\n]+)\r?\nID：[ \t]*(\S+)[ \t]*$/mu.exec(context);
    const structuredContext = context.startsWith('<extra_identity_context>') && context.trimEnd().endsWith('</extra_identity_context>');
    const userid = structuredContext && robot ? identity?.[2] ?? '' : asString(person.userid);
    const name = structuredContext && robot ? identity?.[1]?.trim() ?? '' : asString(person.name);
    if (!userid) throw new ConnectorError('unavailable', '企业微信未返回可验证的账号身份，请重新扫码或更新官方 CLI');
    // Official auth show exposes the public robot ID, never its secret; a new robot changes access scope.
    const details = await program.run(['auth', 'show']);
    const botId = /^Bot ID: (\S+)$/mu.exec(details.stdout)?.[1];
    if (details.exitCode !== 0 || !botId) {
      throw new ConnectorError('unavailable', '无法确认企业微信机器人身份，请重新扫码连接');
    }
    const principalKey = createHash('sha256').update(JSON.stringify(['wecom', botId, robot?.[2] ?? '', userid])).digest('hex');
    return { login: userid, principalKey, ...(name ? { name } : {}) };
  },
  async listResources(program, page) {
    const files = await recentPages(program, page);
    if (page > 1) return files;
    const chats = (await recentSessions(program)).filter(session => asString(session.chat_id)).map(chatResource);
    const mailbox: ConnectorResource = { id: 'mailbox:me', name: '我的企业微信邮箱', private: true, url: '' };
    return { items: [...chats, mailbox, ...wecomAccountResources, ...files.items], hasMore: files.hasMore };
  },
  readTools: [...wecomReadTools, ...wecomAccountTools],
  writeTools: wecomWriteTools,
};
