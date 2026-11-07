import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_GATEWAY_SETTINGS, GatewayStore, type GatewaySettings } from './store.js';

export const GATEWAY_DB_FILE = 'gateway.sqlite';

const FAILURE = 1;
const SETTING_KEYS = ['perUserDaily', 'perUserConcurrency', 'globalDaily', 'globalMonthly'] as const;
type NumericSetting = (typeof SETTING_KEYS)[number];

const USAGE = [
  '用法：pnpm gateway:admin <命令>',
  '  invite <名称>        创建邀请码（只显示一次）',
  '  enterprise <名称>    签发企业设备授权码（只显示一次）',
  '  users                列出用户与今日用量',
  '  revoke-user <id>     撤销用户及其全部设备',
  '  revoke-device <id>   撤销单个设备',
  '  settings             查看当前设置',
  `  set <键> <值>        修改设置，键：${SETTING_KEYS.join('、')}`,
  '  pause / resume       暂停或恢复免费模型',
].join('\n');
const MISSING_DATA_DIR = '未设置 GATEWAY_DATA_DIR，无法确定数据目录';
const MISSING_DATABASE = '数据目录中没有网关数据库：请检查 GATEWAY_DATA_DIR 是否与网关一致，或先启动一次网关';
const UNKNOWN_ID = '未找到该 id';

function isSettingKey(key: string): key is NumericSetting {
  return (SETTING_KEYS as readonly string[]).includes(key);
}

function settingLines(settings: GatewaySettings): string[] {
  return Object.keys(DEFAULT_GATEWAY_SETTINGS).map(key => `${key} = ${String(settings[key as keyof GatewaySettings])}`);
}

function runCommand(store: GatewayStore, argv: string[], out: (line: string) => void): number {
  const [command, ...args] = argv;
  const argument = args[0];
  switch (command) {
    case 'invite': {
      if (!argument) return fail(out, '用法：invite <名称>');
      out(`邀请码（只显示一次）：${store.createInvite(argument).code}`);
      return 0;
    }
    case 'enterprise': {
      if (!argument) return fail(out, '用法：enterprise <名称>');
      const issued = store.issueEnterpriseCode(argument);
      out(`设备 id：${issued.deviceId}`);
      out(`企业授权码（只显示一次）：${issued.code}`);
      return 0;
    }
    case 'users': {
      for (const user of store.listUsers()) out(`${user.userId}\t${user.name}\t今日 ${user.usedToday} 次`);
      return 0;
    }
    case 'revoke-user':
    case 'revoke-device': {
      if (!argument) return fail(out, `用法：${command} <id>`);
      const found = command === 'revoke-user' ? store.revokeUser(argument) : store.revokeDevice(argument);
      if (!found) return fail(out, UNKNOWN_ID);
      out('已撤销');
      return 0;
    }
    case 'settings': {
      for (const line of settingLines(store.readSettings())) out(line);
      return 0;
    }
    case 'set': {
      const raw = args[1];
      const value = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!argument || !isSettingKey(argument) || !Number.isSafeInteger(value)) {
        return fail(out, `用法：set <${SETTING_KEYS.join('|')}> <非负整数>（暂停请用 pause / resume）`);
      }
      for (const line of settingLines(store.updateSettings({ [argument]: value }))) out(line);
      return 0;
    }
    case 'pause':
    case 'resume': {
      store.updateSettings({ paused: command === 'pause' });
      out(command === 'pause' ? '已暂停免费模型' : '已恢复免费模型');
      return 0;
    }
    default:
      return fail(out, USAGE);
  }
}

function fail(out: (line: string) => void, message: string): number {
  out(message);
  return FAILURE;
}

/**
 * Operates directly on the gateway's SQLite file, so it never needs the HTTP server to be reachable.
 * Only the gateway process creates that file: a pause or revoke written to a fresh database would change nothing live.
 */
export function runAdmin(argv: string[], dataDir: string, out: (line: string) => void): number {
  const path = join(dataDir, GATEWAY_DB_FILE);
  if (!existsSync(path)) return fail(out, MISSING_DATABASE);
  const store = new GatewayStore(path);
  try {
    return runCommand(store, argv, out);
  } finally {
    store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dataDir = process.env.GATEWAY_DATA_DIR;
  if (!dataDir) {
    console.error(MISSING_DATA_DIR);
    process.exit(FAILURE);
  }
  process.exit(runAdmin(process.argv.slice(2), dataDir, line => process.stdout.write(`${line}\n`)));
}
