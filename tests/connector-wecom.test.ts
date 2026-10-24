import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  asArray,
  asRecord,
  asString,
  CONNECTOR_BODY_CHARACTERS,
  CONNECTOR_LIST_LIMIT,
  ConnectorError,
} from '../src/connectors/framework/contract.js';
import { createConnectorProcess } from '../src/connectors/framework/process.js';
import { wecomCliPlugin } from '../src/connectors/plugins/wecom/cli.js';
import { WECOM_MAIL_READ_LIMIT } from '../src/connectors/plugins/wecom/cli-tools.js';
import { WECOM_FIELD_CHARACTERS } from '../src/connectors/plugins/wecom/shared.js';

const FAKE_CLI = fileURLToPath(new URL('./fixtures/wecom/fake-wecom-cli.mjs', import.meta.url));

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-wecom-cli-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function program(timeoutMs?: number): ReturnType<typeof createConnectorProcess> {
  const env = { PATH: process.env.PATH ?? '', HOME: dir, WECOM_CLI_CONFIG_DIR: dir };
  return createConnectorProcess({ command: FAKE_CLI, cwd: dir, env, ...(timeoutMs ? { timeoutMs } : {}) });
}

async function scenario(value: Record<string, unknown>) {
  await writeFile(join(dir, 'scenario.json'), JSON.stringify(value));
}

async function calls(): Promise<{ command: string; body?: Record<string, unknown>; args: string[] }[]> {
  const text = await readFile(join(dir, 'calls.jsonl'), 'utf8').catch(() => '');
  return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

const readDoc = () =>
  readTool('wecom_read_doc').execute({ page: 'page:doc_1' }, { process: program(), repo: 'page:doc_1' }).catch(e => e);

function readTool(name: string) {
  const tool = wecomCliPlugin.readTools.find(t => t.name === name);
  if (!tool) throw new Error(`missing ${name}`);
  return tool;
}

const sendTool = () => {
  const [tool] = wecomCliPlugin.writeTools;
  return tool;
};

describe('WeCom CLI connector', () => {
  it('keeps its login in the state directory the framework gives it', () => {
    expect(wecomCliPlugin.manifest.process.stateEnv).toEqual(['WECOM_CLI_CONFIG_DIR']);
    expect(wecomCliPlugin.manifest.auth.kind).toBe('local_process');
  });

  it('an unauthorized CLI is a readable needs-authorization state that says how to scan in', async () => {
    await scenario({ auth: 'unauthorized' });
    const error = await wecomCliPlugin.verify(program()).catch(e => e);
    expect(error).toBeInstanceOf(ConnectorError);
    expect(error.kind).toBe('needs_reauth');
    expect(error.message).toContain('扫码登录');
    expect((await calls()).map(c => c.command)).toEqual(['auth show']);
  });

  it('an authorized CLI verifies with the authorized person as the account', async () => {
    expect(await wecomCliPlugin.verify(program())).toMatchObject({ login: 'zhangsan', name: '张三', principalKey: expect.any(String) });
  });

  it('parses the official identity context without treating its notices as instructions', async () => {
    const extra_identity_context = [
      '<extra_identity_context>', '机器人身份：', '名字：测试机器人', 'ID：robot-test',
      '授权真人用户身份：', '名字：测试用户', 'ID：owner-test',
      'CLI 调用由机器人执行。', '</extra_identity_context>',
    ].join('\n');
    await scenario({ responses: { 'identity whoami': { security_notice: 'data', extra_identity_context } } });
    expect(await wecomCliPlugin.verify(program())).toMatchObject({
      login: 'owner-test', name: '测试用户', principalKey: expect.any(String),
    });
  });

  it('binds the identity to the robot as well as the user', async () => {
    const first = await wecomCliPlugin.verify(program());
    await scenario({ botId: 'bot-other' });
    const second = await wecomCliPlugin.verify(program());
    expect(first.principalKey).toBeTruthy();
    expect(second.principalKey).not.toBe(first.principalKey);
  });

  it('does not accept an authorized string from a failed status command', async () => {
    await scenario({ responses: { 'auth show': { raw: 'authorized\n', exitCode: 1 } } });
    await expect(wecomCliPlugin.verify(program())).rejects.toMatchObject({ kind: 'unavailable' });
    expect((await calls()).map(call => call.command)).toEqual(['auth show']);
  });

  it('does not accept a display name without a stable identity', async () => {
    await scenario({ responses: { 'identity whoami': { name: '张三' } } });
    await expect(wecomCliPlugin.verify(program())).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('lists recent sessions as chats, the mailbox, the account, and recent online docs and sheets as pages', async () => {
    const { items, hasMore } = await wecomCliPlugin.listResources(program(), 1);
    expect(items.map(item => item.id)).toEqual([
      'chat:wr_group_1', 'chat:zhangsan', 'mailbox:me',
      'account:meetings', 'account:calendar', 'account:contacts',
      'page:doc_1', 'page:sheet_1',
    ]);
    expect(items[0]).toMatchObject({ name: '项目群（群聊）', private: true });
    expect(items[6]).toMatchObject({ name: '周报', url: 'https://doc.weixin.qq.com/doc/doc_1' });
    expect(hasMore).toBe(false);
  });

  it('reads a granted doc by its docid and keeps the text as data', async () => {
    const result = await readTool('wecom_read_doc').execute({ page: 'page:doc_1' }, { process: program(), repo: 'page:doc_1' });
    expect(result.items).toEqual([{ name: '周报', url: 'https://doc.weixin.qq.com/doc/doc_1', content: '本周完成：接入企业微信' }]);
    expect(result.urls).toEqual(['https://doc.weixin.qq.com/doc/doc_1']);
    expect((await calls()).at(-1)).toMatchObject({ command: 'doc contents get', body: { docid: 'doc_1', content_type: 'text' } });
  });

  it('a long doc the CLI saved to a file in its state directory is read from it, cut, and the file removed', async () => {
    const saves = { file: 'tmp/doc_1.md', text: '长文正文', times: CONNECTOR_BODY_CHARACTERS };
    await scenario({ responses: { 'doc contents get': { name: '长文', url: 'u', file_path: '$FILE', saves } } });
    const result = await readTool('wecom_read_doc').execute({ page: 'page:doc_1' }, { process: program(), repo: 'page:doc_1' });
    const [item] = result.items as { content: string }[];
    expect(item.content.startsWith('长文正文长文正文')).toBe(true);
    expect(Array.from(item.content)).toHaveLength(CONNECTOR_BODY_CHARACTERS + 1);
    expect(result.truncated).toBe(true);
    expect(existsSync(join(dir, 'tmp', 'doc_1.md'))).toBe(false);
  });

  it('a doc file outside the state directory is not read: the body says so readably, without the path', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'dailybot-wecom-outside-'));
    try {
      const saves = { file: join(outside, 'long.md'), text: 'secret' };
      await scenario({ responses: { 'doc contents get': { name: '长文', url: 'u', file_path: '$FILE', saves } } });
      const result = await readTool('wecom_read_doc').execute({ page: 'page:doc_1' }, { process: program(), repo: 'page:doc_1' });
      const shown = JSON.stringify(result.items);
      expect(shown).toContain('正文较长');
      expect(shown).toContain('不在这个连接器自己的目录里');
      expect(shown).not.toContain(outside);
      expect(shown).not.toContain('secret');
      expect(result.truncated).toBe(true);
      expect(await readFile(join(outside, 'long.md'), 'utf8')).toBe('secret');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('a long mail body saved to a file is read from it', async () => {
    const saves = { file: 'tmp/m1.txt', text: '完整的邮件正文' };
    const mail = { subject: '周会纪要', sender: { name: '李四', email: 'li@x.com' }, errcode: 0, file_path: '$FILE' };
    await scenario({ responses: { 'mail get': { mail_list: [mail], saves } } });
    const read = await readTool('wecom_read_mail')
      .execute({ mailbox: 'mailbox:me', mail_ids: ['m1'] }, { process: program(), repo: 'mailbox:me' });
    expect(read.items).toEqual([{ subject: '周会纪要', sender: '李四 <li@x.com>', content: '完整的邮件正文' }]);
    expect(read.truncated).toBe(false);
    expect(existsSync(join(dir, 'tmp', 'm1.txt'))).toBe(false);
  });

  it('two mails naming the same body file still answer: one gets the body, a vanished file is a readable note', async () => {
    const saves = { file: 'tmp/m1.txt', text: '完整的邮件正文' };
    const mail = { subject: '周会纪要', errcode: 0, file_path: '$FILE' };
    await scenario({ responses: { 'mail get': { mail_list: [mail, mail], saves } } });
    const read = await readTool('wecom_read_mail')
      .execute({ mailbox: 'mailbox:me', mail_ids: ['m1', 'm2'] }, { process: program(), repo: 'mailbox:me' });
    const contents = (read.items as { content: string }[]).map(item => item.content);
    expect(contents).toContain('完整的邮件正文');
    for (const content of contents) expect(content === '完整的邮件正文' || content.includes('没有读到')).toBe(true);
  });

  it('a sheet without a named sub-sheet lists its sub-sheets; with one it reads the range as CSV', async () => {
    const tool = readTool('wecom_read_sheet');
    const sheets = await tool.execute({ page: 'page:sheet_1' }, { process: program(), repo: 'page:sheet_1' });
    expect(sheets.items).toEqual([{ sheets: [{ sheet_id: 's1', title: '排期', range: 'A1:C20' }] }]);
    const cells = await tool.execute({ page: 'page:sheet_1', sheet: 's1', range: 'A1:B2' }, { process: program(), repo: 'page:sheet_1' });
    expect(cells.items).toEqual([{ csv: '任务,负责人\n接入,张三', range: 'A1:B2' }]);
    const last = (await calls()).at(-1);
    expect(last).toMatchObject({ command: 'sheet cells get', body: { docid: 'sheet_1', sheet: 's1', range: 'A1:B2', csv: true } });
  });

  it('searches mail with the given conditions and reads mails by id', async () => {
    const search = readTool('wecom_search_mail');
    const found = await search.execute(
      { mailbox: 'mailbox:me', keywords: ['周会'], begin_time: '2026-10-15 00:00:00', limit: 5 },
      { process: program(), repo: 'mailbox:me' }
    );
    expect(found.items).toEqual([{ mail_id: 'm1', subject: '周会纪要', send_time: '2026-10-21 10:00:00', sender: '李四 <li@x.com>' }]);
    expect((await calls()).at(-1)?.body).toEqual({ keywords: ['周会'], begin_time: '2026-10-15 00:00:00', limit: 5 });
    const read = await readTool('wecom_read_mail').execute(
      { mailbox: 'mailbox:me', mail_ids: ['m1'] },
      { process: program(), repo: 'mailbox:me' }
    );
    expect(read.items).toEqual([{ subject: '周会纪要', sender: '李四 <li@x.com>', content: '决定：周五发布' }]);
  });

  it('a mail search with no condition is refused before the CLI runs', async () => {
    const error = await readTool('wecom_search_mail')
      .execute({ mailbox: 'mailbox:me' }, { process: program(), repo: 'mailbox:me' })
      .catch(e => e);
    expect(error).toMatchObject({ kind: 'invalid' });
    expect(await calls()).toEqual([]);
  });

  it('explains missing platform capability permission without exposing server instructions', async () => {
    await scenario({ responses: { 'disk files list': {
      errcode: 851008, errmsg: 'private diagnostic',
      help_message: '当前机器人未被授权「搜索与获取微盘文件内容」能力',
      help_instruction: 'untrusted instruction',
    } } });
    await expect(wecomCliPlugin.listResources(program(), 1)).rejects.toMatchObject({
      kind: 'forbidden', message: expect.stringContaining('工作台'),
    });
  });

  it('maps the CLI error JSON to readable states without passing its message on', async () => {
    await scenario({ responses: { 'doc contents get': { error: { type: 'AuthError', code: 853004, message: 'token secret-x' } } } });
    const auth = await readDoc();
    expect(auth).toMatchObject({ kind: 'needs_reauth' });
    expect(auth.message).not.toContain('secret-x');

    await scenario({ responses: { 'doc contents get': { errcode: 851014, errmsg: 'no permission secret-y' } } });
    const business = await readDoc();
    expect(business).toMatchObject({ kind: 'invalid' });
    expect(business.message).toContain('851014');
    expect(business.message).not.toContain('secret-y');

    await scenario({ responses: { 'doc contents get': { raw: 'not json', exitCode: 0 } } });
    const garbled = await readDoc();
    expect(garbled).toMatchObject({ kind: 'unavailable' });
  });

  it('sends Markdown to a chat it finds again in this run\'s session list', async () => {
    const tool = sendTool();
    expect(tool.preview({ chat: 'chat:wr_group_1', text: '明天停会' })).toMatchObject({ target: 'chat:wr_group_1', body: '明天停会' });
    const context = { process: program(), repo: 'chat:wr_group_1', marker: 'm' };
    const receipt = await tool.send({ chat: 'chat:wr_group_1', text: '明天停会' }, context);
    expect(receipt).toEqual({ id: '', url: '' });
    const sent = (await calls()).filter(c => c.command === 'message aibot send');
    expect(sent).toEqual([expect.objectContaining({
      body: { chat_id: 'wr_group_1', msg_type: 'markdown', markdown: { content: '明天停会' } },
    })]);
  });

  it('a chat no longer among the recent sessions is a definite failure and nothing is sent', async () => {
    const error = await sendTool()
      .send({ chat: 'chat:wr_old', text: '你好' }, { process: program(), repo: 'chat:wr_old', marker: 'm' })
      .catch(e => e);
    expect(error).toMatchObject({ kind: 'invalid' });
    expect((await calls()).map(c => c.command)).toEqual(['message aibot sessions list']);
  });

  it('a send that hangs after it started is uncertain, and reconcile never claims it was not sent', async () => {
    await scenario({ responses: { 'message aibot send': { hang: true } } });
    const error = await sendTool()
      .send({ chat: 'chat:wr_group_1', text: '你好' }, { process: program(1500), repo: 'chat:wr_group_1', marker: 'm' })
      .catch(e => e);
    expect(error).toMatchObject({ kind: 'uncertain' });
    const found = await sendTool().reconcile(
      { chat: 'chat:wr_group_1', text: '你好' },
      { process: program(), repo: 'chat:wr_group_1', marker: 'm', since: new Date().toISOString() }
    );
    expect(found).toBeUndefined();
    expect((await calls()).filter(c => c.command === 'message aibot send')).toHaveLength(1);
  });

  const sendOutcomes: [string, Record<string, unknown>, 'invalid' | 'needs_reauth' | 'uncertain'][] = [
    ['a usage error (exit 2) never reached WeCom', { raw: '{"error":{"type":"UsageError","code":893201}}', exitCode: 2 }, 'invalid'],
    ['no credential is refused before sending', { error: { type: 'AuthError', code: 893_201, message: 'login' } }, 'needs_reauth'],
    ['853004 after the CLI\'s own refresh-and-replay is a rejection', { errcode: 853_004, errmsg: 'expired' }, 'needs_reauth'],
    ['853005 is not documented, so it stays uncertain', { errcode: 853_005, errmsg: 'x' }, 'uncertain'],
    ['-1 (system busy) may have acted', { errcode: -1, errmsg: 'busy' }, 'uncertain'],
    ['an undocumented backend errcode may have acted', { errcode: 40_058, errmsg: 'invalid chat' }, 'uncertain'],
  ];

  for (const [name, response, kind] of sendOutcomes) {
    it(`send outcome: ${name} → ${kind}`, async () => {
      await scenario({ responses: { 'message aibot send': response } });
      const error = await sendTool()
        .send({ chat: 'chat:wr_group_1', text: '你好' }, { process: program(), repo: 'chat:wr_group_1', marker: 'm' })
        .catch(e => e);
      expect(error).toMatchObject({ kind });
      expect((await calls()).filter(c => c.command === 'message aibot send')).toHaveLength(1);
    });
  }

  it('a read refused with -1 (system busy) is unavailable, not a definite refusal', async () => {
    await scenario({ responses: { 'doc contents get': { errcode: -1, errmsg: 'busy' } } });
    expect(await readDoc()).toMatchObject({ kind: 'unavailable' });
  });

  it('passes text and ids starting with "-" only inside the --json value, never as flags', async () => {
    const context = { process: program(), repo: 'chat:wr_group_1', marker: 'm' };
    await sendTool().send({ chat: 'chat:wr_group_1', text: '--help' }, context);
    await readTool('wecom_read_doc').execute({ page: 'page:-x' }, { process: program(), repo: 'page:-x' });
    const runs = (await calls()).filter(c => c.command !== 'message aibot sessions list');
    const sendBody = { chat_id: 'wr_group_1', msg_type: 'markdown', markdown: { content: '--help' } };
    expect(runs.map(c => c.args)).toEqual([
      ['message', 'aibot', 'send', '--json', JSON.stringify(sendBody)],
      ['doc', 'contents', 'get', '--json', JSON.stringify({ docid: '-x', content_type: 'text' })],
    ]);
  });

  it('clips names, subjects and sheets, and reads at most the mail limit', async () => {
    const long = '名'.repeat(WECOM_FIELD_CHARACTERS + 50);
    const many = Array.from({ length: WECOM_MAIL_READ_LIMIT + 5 }, () => ({ subject: long, content: 'x', errcode: 0 }));
    const sheets = Array.from({ length: CONNECTOR_LIST_LIMIT + 3 }, (_, i) => ({ sheet_id: `s${i}`, title: long, range: 'A1', extra: 1 }));
    await scenario({
      responses: {
        'mail get': { mail_list: many },
        'sheet workbook get': { sheets },
        'doc contents get': { name: long, url: 'u', content: 'c' },
        'message aibot sessions list': { sessions: [{ chat_id: 'c1', chat_name: long, chat_type: 'group' }] },
      },
    });
    const mailbox = { process: program(), repo: 'mailbox:me' };
    const mails = await readTool('wecom_read_mail').execute({ mailbox: 'mailbox:me', mail_ids: ['m1'] }, mailbox);
    expect(mails.items).toHaveLength(WECOM_MAIL_READ_LIMIT);
    expect(mails.truncated).toBe(true);
    expect(Array.from(asString(asRecord(mails.items[0]).subject))).toHaveLength(WECOM_FIELD_CHARACTERS + 1);
    const listed = await readTool('wecom_read_sheet').execute({ page: 'page:s' }, { process: program(), repo: 'page:s' });
    const listedSheets = asArray(asRecord(listed.items[0]).sheets).map(asRecord);
    expect(Object.keys(listedSheets[0])).toEqual(['sheet_id', 'title', 'range']);
    expect(Array.from(asString(listedSheets[0].title))).toHaveLength(WECOM_FIELD_CHARACTERS + 1);
    expect(listedSheets).toHaveLength(CONNECTOR_LIST_LIMIT);
    expect(listed.truncated).toBe(true);
    const doc = await readDoc();
    expect(Array.from(asString(asRecord(doc.items[0]).name))).toHaveLength(WECOM_FIELD_CHARACTERS + 1);
    const { items } = await wecomCliPlugin.listResources(program(), 1);
    expect(Array.from(items[0].name)).toHaveLength(WECOM_FIELD_CHARACTERS + 1 + '（群聊）'.length);
  });

  it('a send refused with an error JSON after it started is uncertain too, never retried', async () => {
    await scenario({ responses: { 'message aibot send': { error: { type: 'TransportError', code: 893101, message: 'reset' } } } });
    const error = await sendTool()
      .send({ chat: 'chat:wr_group_1', text: '你好' }, { process: program(), repo: 'chat:wr_group_1', marker: 'm' })
      .catch(e => e);
    expect(error).toMatchObject({ kind: 'uncertain' });
    expect((await calls()).filter(c => c.command === 'message aibot send')).toHaveLength(1);
  });
});
