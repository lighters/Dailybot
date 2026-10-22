#!/usr/bin/env node
// A stand-in for the official wecom-cli. It reads its scenario from scenario.json in WECOM_CLI_CONFIG_DIR and
// appends every call to calls.jsonl there, so a test can set behaviour and check what was run.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFakeQr } from '../fake-qr.mjs';

const dir = process.env.WECOM_CLI_CONFIG_DIR ?? '';
const scenarioFile = join(dir, 'scenario.json');
const scenario = existsSync(scenarioFile) ? JSON.parse(readFileSync(scenarioFile, 'utf8')) : {};
const args = process.argv.slice(2);
const command = args.filter(arg => !arg.startsWith('--') && !arg.startsWith('{')).join(' ');
const jsonIndex = args.indexOf('--json');
const body = jsonIndex >= 0 ? JSON.parse(args[jsonIndex + 1]) : undefined;
appendFileSync(join(dir, 'calls.jsonl'), `${JSON.stringify({ command, body, args })}\n`);

const print = value => process.stdout.write(JSON.stringify(value));
const fail = (type, code, message) => {
  print({ error: { type, code, message } });
  process.exit(1);
};

/**
 * `auth init` as Settings runs it (docs/cli-reference.md): no prompts, no browser, the QR written as a PNG to the
 * --output-qrcode path. It waits for a `scanned` file in the config directory (the test or e2e "scans"), then
 * records the login in scenario.json and exits 0.
 */
function authInit() {
  const qrIndex = args.indexOf('--output-qrcode');
  if (!args.includes('--noninteractive') || !args.includes('--no-browser') || qrIndex < 0) {
    fail('UsageError', 893002, 'auth init needs a terminal');
  }
  writeFakeQr(args[qrIndex + 1], 1);
  process.stderr.write('请使用企业微信扫描二维码\n');
  const waiting = setInterval(() => {
    if (!existsSync(join(dir, 'scanned'))) return;
    clearInterval(waiting);
    writeFileSync(scenarioFile, JSON.stringify({ ...scenario, auth: 'authorized' }));
    process.stderr.write('auth init completed\n');
    process.exit(0);
  }, 100);
}

const override = scenario.responses?.[command];
if (command.startsWith('auth init')) authInit();
else if (override?.hang) setInterval(() => undefined, 1000);
else if (override?.error) fail(override.error.type, override.error.code, override.error.message);
else if (override?.raw !== undefined) {
  process.stdout.write(override.raw);
  process.exit(override.exitCode ?? 0);
} else if (override) print(override);
else if (command === 'auth show') process.stdout.write(`${scenario.auth ?? 'authorized'}\n`);
else if (command === 'identity whoami') print({ errcode: 0, name: '张三', userid: 'zhangsan' });
else if (command === 'message aibot sessions list') {
  print({
    sessions: [
      { chat_id: 'wr_group_1', chat_name: '项目群', chat_type: 'group', last_msg_time: '2026-10-22 09:00:00' },
      { chat_id: 'zhangsan', chat_name: '张三', chat_type: 'single', last_msg_time: '2026-10-21 18:00:00' },
    ],
    sessions_count: 2,
  });
} else if (command === 'disk files list') {
  print({
    has_more: false,
    files: [
      { id: 'f1', type: 'word', docid: 'doc_1', file_name: '周报', doc_url: 'https://doc.weixin.qq.com/doc/doc_1' },
      { id: 'f2', type: 'sheet', docid: 'sheet_1', file_name: '排期表', doc_url: 'https://doc.weixin.qq.com/sheet/sheet_1' },
      { id: 'f3', type: 'file', file_name: 'logo.png' },
    ],
  });
} else if (command === 'doc contents get') {
  print({ name: '周报', url: 'https://doc.weixin.qq.com/doc/doc_1', content: '本周完成：接入企业微信', version: 3 });
} else if (command === 'sheet workbook get') {
  print({ sheets: [{ sheet_id: 's1', title: '排期', range: 'A1:C20' }] });
} else if (command === 'sheet cells get') {
  print({ csv_data: '任务,负责人\n接入,张三', actual_range: 'A1:B2', truncated: false });
} else if (command === 'mail search') {
  print({
    has_more: false,
    mails_count: 1,
    mails: [{ mail_id: 'm1', subject: '周会纪要', send_time: '2026-10-21 10:00:00', sender: { name: '李四', email: 'li@x.com' } }],
  });
} else if (command === 'mail get') {
  print({ mail_list: [{ subject: '周会纪要', content: '决定：周五发布', sender: { name: '李四', email: 'li@x.com' }, errcode: 0 }] });
} else if (command === 'message aibot send') print({ errcode: 0, errmsg: 'ok' });
else fail('UsageError', 893201, `unknown command ${command}`);
