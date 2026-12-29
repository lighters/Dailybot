import { Type, type TSchema } from '@earendil-works/pi-ai';
import {
  asArray,
  asNumber,
  asRecord,
  asString,
  clip,
  CONNECTOR_BODY_CHARACTERS,
  CONNECTOR_LIST_LIMIT,
  ConnectorError,
  type ConnectorProcess,
  type ConnectorProcessRuns,
  type ConnectorReadTool,
  type ConnectorWriteProcess,
  type ConnectorWriteTool,
  type ProcessOutput,
} from '../../framework/contract.js';
import {
  cliArgs,
  cliResult,
  field,
  readCli,
  recentSessions,
  resourceId,
  WECOM_FIELD_CHARACTERS,
  wecomDataNote,
  wecomPageLink,
  wecomTime,
} from './shared.js';

/** The CLI's documented caps: 10 search keywords (OR), and mails read per call kept small for the context. */
const WECOM_KEYWORD_LIMIT = 10;
export const WECOM_MAIL_READ_LIMIT = 10;
const DEFAULT_MAIL_LIMIT = 10;
const A1_RANGE = '^[A-Z]{1,3}[0-9]{1,7}(:[A-Z]{1,3}[0-9]{1,7})?$';
const LONG_BODY = '正文较长，企业微信 CLI 把它写到了本机文件';
const DATA_NOTE = wecomDataNote('名称、标题和链接');

const PAGE = Type.String({ description: '已授权的在线文档或表格，格式 page:<docid>' });
const MAILBOX = Type.String({ description: '已授权的邮箱，固定为 mailbox:me' });
const TIME = (label: string) => wecomTime(label, '（企业微信服务器时间）');
const FIELD = (description: string) => Type.Optional(Type.String({ minLength: 1, maxLength: WECOM_FIELD_CHARACTERS, description }));

function person(value: unknown): string {
  const record = asRecord(value);
  const name = field(record.name);
  const email = field(record.email);
  return name && email ? `${name} <${email}>` : name || email;
}

/**
 * A body the CLI either returned inline or, when long, saved to a file and returned as `file_path`. The file is read
 * through the framework (the state directory's tmp only, written by this run, size-capped) and deleted; a refusal
 * becomes a readable note instead of failing the whole call.
 */
async function bodyText(
  program: ConnectorProcess,
  output: ProcessOutput,
  record: Record<string, unknown>
): Promise<[content: string, cut: boolean, unavailable?: true]> {
  const content = asString(record.content);
  if (content) return clip(content);
  const file = asString(record.file_path);
  if (!file) return ['', false];
  try {
    const saved = await program.readOutputFile(file, output);
    return [saved.text, saved.truncated];
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    return [`（${LONG_BODY}，但没有读到：${error.message}；请在企业微信里打开原文查看）`, true, true];
  }
}

const readDocParameters = Type.Object({
  page: PAGE,
  format: Type.Optional(Type.Union([Type.Literal('text'), Type.Literal('markdown')], { description: '正文格式，默认 text' })),
});

const readDoc: ConnectorReadTool<typeof readDocParameters, { process: ConnectorProcess }> = {
  name: 'wecom_read_doc',
  label: '读取企业微信文档',
  description: `读取一篇已授权的企业微信在线文档（doc）的标题、链接和正文。${DATA_NOTE}`,
  effect: 'read',
  resource: 'page',
  parameters: readDocParameters,
  async execute(args, { process: program, repo }) {
    const body = { docid: resourceId(repo), content_type: args.format ?? 'text' };
    const output = await program.run(cliArgs(['doc', 'contents', 'get'], body));
    const data = cliResult(output);
    const [content, truncated, missing] = await bodyText(program, output, data);
    const link = wecomPageLink(data.url);
    const url = link?.kind === 'doc' && link.docid === body.docid ? link.url : '';
    const items = [{ name: field(data.name), url, content }];
    const revision = asNumber(data.version);
    const mismatch = (!!link && !url) || (data.docid !== undefined && data.docid !== body.docid);
    const coverage = {
      ...(missing ? { unavailable: 1 } : {}),
      ...(mismatch ? { documentMismatch: true } : {}),
      ...(revision !== undefined ? { documentRevision: revision } : {}),
    };
    return { items, urls: url ? [url] : [], truncated: truncated || data.truncated === true, coverage };
  },
};

const readSheetParameters = Type.Object({
  page: PAGE,
  sheet: FIELD('子表 ID 或名称；不填时先列出这个表格的子表'),
  range: Type.Optional(Type.String({ pattern: A1_RANGE, description: '读取范围，大写 A1 写法，例如 A1:D20；读某个子表时必填' })),
});

const readSheet: ConnectorReadTool<typeof readSheetParameters, { process: ConnectorProcess }> = {
  name: 'wecom_read_sheet',
  label: '读取企业微信表格',
  description: `读取一张已授权的企业微信在线表格：不填 sheet 时列出子表和范围，填 sheet 与 range 时以 CSV 返回该区域。${DATA_NOTE}`,
  effect: 'read',
  resource: 'page',
  parameters: readSheetParameters,
  async execute(args, { process: program, repo }) {
    const docid = resourceId(repo);
    if (!args.sheet) {
      const data = await readCli(program, ['sheet', 'workbook', 'get'], { docid });
      const sheets = asArray(data.sheets);
      // WeCom documents name for sub-sheets. Also accept title for compatibility.
      const listed = sheets.slice(0, CONNECTOR_LIST_LIMIT).map(value => {
        const sheet = asRecord(value);
        return { sheet_id: field(sheet.sheet_id), title: field(sheet.name) || field(sheet.title), range: field(sheet.range) };
      });
      return { items: [{ sheets: listed }], urls: [], truncated: sheets.length > CONNECTOR_LIST_LIMIT };
    }
    if (!args.range) throw new ConnectorError('invalid', '读取子表时请给出范围，例如 A1:D20');
    const data = await readCli(program, ['sheet', 'cells', 'get'], { docid, sheet: args.sheet, range: args.range, csv: true });
    const [csv, clipped] = clip(asString(data.csv_data));
    return { items: [{ csv, range: asString(data.actual_range) }], urls: [], truncated: clipped || data.truncated === true };
  },
};

const searchMailParameters = Type.Object({
  mailbox: MAILBOX,
  keywords: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: WECOM_FIELD_CHARACTERS }), {
    minItems: 1,
    maxItems: WECOM_KEYWORD_LIMIT,
    description: '标题或正文关键词，命中任意一个即可',
  })),
  sender: FIELD('发件人邮箱地址或姓名'),
  receiver: FIELD('收件人邮箱地址或姓名'),
  begin_time: TIME('起始时间'),
  end_time: TIME('结束时间'),
  only_unread: Type.Optional(Type.Boolean({ description: '只看未读邮件' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: CONNECTOR_LIST_LIMIT, description: `最多返回几封，默认 ${DEFAULT_MAIL_LIMIT}` })),
});

const CONDITIONS = ['keywords', 'sender', 'receiver', 'begin_time', 'end_time', 'only_unread'] as const;

const searchMail: ConnectorReadTool<typeof searchMailParameters, { process: ConnectorProcess }> = {
  name: 'wecom_search_mail',
  label: '搜索企业微信邮件',
  description: [
    '在已授权的企业微信邮箱里按关键词、发件人、收件人或时间搜索邮件，返回标题、时间和发件人；',
    `至少给一个条件。mail_id 只用于 wecom_read_mail 读取正文。${DATA_NOTE}`,
  ].join(''),
  effect: 'read',
  resource: 'mailbox',
  parameters: searchMailParameters,
  async execute(args, { process: program }) {
    const conditions = Object.fromEntries(CONDITIONS.filter(key => args[key] !== undefined).map(key => [key, args[key]]));
    if (!Object.keys(conditions).length) throw new ConnectorError('invalid', '请至少给出一个搜索条件，例如关键词或时间范围');
    const limit = Math.min(args.limit ?? DEFAULT_MAIL_LIMIT, CONNECTOR_LIST_LIMIT);
    const data = await readCli(program, ['mail', 'search'], { ...conditions, limit });
    const items = asArray(data.mails).slice(0, limit).map(value => {
      const mail = asRecord(value);
      return {
        // An id is passed back unchanged, never cut.
        mail_id: asString(mail.mail_id),
        subject: field(mail.subject),
        send_time: field(mail.send_time),
        sender: person(mail.sender),
      };
    });
    return { items, urls: [], truncated: data.has_more === true };
  },
};

const readMailParameters = Type.Object({
  mailbox: MAILBOX,
  mail_ids: Type.Array(Type.String({ minLength: 1, maxLength: WECOM_FIELD_CHARACTERS }), {
    minItems: 1,
    maxItems: WECOM_MAIL_READ_LIMIT,
    description: 'wecom_search_mail 返回的 mail_id',
  }),
});

const readMail: ConnectorReadTool<typeof readMailParameters, { process: ConnectorProcess }> = {
  name: 'wecom_read_mail',
  label: '读取企业微信邮件',
  description: `按 wecom_search_mail 返回的 mail_id 读取邮件正文（不下载附件、不标记已读）。${DATA_NOTE}`,
  effect: 'read',
  resource: 'mailbox',
  parameters: readMailParameters,
  async execute(args, { process: program }) {
    const output = await program.run(cliArgs(['mail', 'get'], { mail_ids: args.mail_ids }));
    const data = cliResult(output);
    const mails = asArray(data.mail_list);
    let truncated = mails.length > WECOM_MAIL_READ_LIMIT;
    let unavailable = 0;
    const items = await Promise.all(mails.slice(0, WECOM_MAIL_READ_LIMIT).map(async value => {
      const mail = asRecord(value);
      const errcode = asNumber(mail.errcode);
      if (errcode) {
        unavailable++;
        return { error: `这封邮件读取失败（代码 ${errcode}）` };
      }
      const [content, clipped, missing] = await bodyText(program, output, mail);
      if (missing) unavailable++;
      truncated ||= clipped;
      const to = asArray(mail.to).slice(0, CONNECTOR_LIST_LIMIT).map(person).filter(Boolean);
      return { subject: field(mail.subject), sender: person(mail.sender), ...(to.length ? { to } : {}), content };
    }));
    const partial = items.length < args.mail_ids.length;
    return { items, urls: [], truncated, ...(unavailable || partial ? { coverage: { unavailable, partial } } : {}) };
  },
};

const sendParameters = Type.Object({
  chat: Type.String({ description: '已授权的会话，格式 chat:<chat_id>' }),
  text: Type.String({ minLength: 1, maxLength: CONNECTOR_BODY_CHARACTERS, description: '消息内容，按 Markdown 发送' }),
});

const sendMessage: ConnectorWriteTool<typeof sendParameters, { process: ConnectorWriteProcess }, { process: ConnectorProcessRuns }> = {
  name: 'wecom_send_message',
  label: '发送企业微信消息',
  description: '以企业微信机器人身份向一个已授权的会话发送 Markdown 消息；企业微信只允许发给机器人最近有往来的会话。',
  effect: 'external_send',
  editable: 'text',
  parameters: sendParameters,
  preview: args => ({ target: args.chat, title: '发送企业微信消息', body: args.text }),
  async send(args, { process: program, repo }) {
    const chatId = resourceId(repo);
    // The CLI only accepts a chat_id taken from this run's session list, never a remembered one.
    const session = (await recentSessions(program)).find(item => asString(item.chat_id) === chatId);
    if (!session) throw new ConnectorError('invalid', '这个会话已不在机器人最近的会话里，企业微信不允许发送；请先在企业微信里和机器人互动一次');
    // No marker is added: WeCom offers no way to read sent messages back, so it could only show up as stray text.
    const body = { chat_id: chatId, msg_type: 'markdown', markdown: { content: args.text } };
    const data = cliResult(await program.runOnce(cliArgs(['message', 'aibot', 'send'], body)), true);
    return { id: asString(data.msgid), url: '' };
  },
  // There is no documented read-back of sent messages, so an uncertain send stays uncertain for the user to check.
  reconcile: async () => undefined,
};

type ProcessRead = ConnectorReadTool<TSchema, { process: ConnectorProcess }>;
type ProcessWrite = ConnectorWriteTool<TSchema, { process: ConnectorWriteProcess }, { process: ConnectorProcessRuns }>;

export const wecomReadTools: readonly ProcessRead[] = [readDoc, readSheet, searchMail, readMail];
export const wecomWriteTools: readonly ProcessWrite[] = [sendMessage];
