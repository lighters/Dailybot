import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { BotService } from '../../src/bots/service.js';
import { CONNECTOR_CREDENTIALS_FILE } from '../../src/connectors/framework/service.js';
import { nextOccurrence, type RoutineSchedule } from '../../src/routines/schedule.js';
import { ProductStore } from '../../src/storage/product-store.js';

// R2-19 evidence: a synthetic IMAP install that points at a closed local port (polls fail and are retried, nothing
// leaves the machine), a granted inbox, two mail-triggered plans and one scheduled plan for contrast.
const dir = process.argv[2];
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-mail-trigger.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const meeting = bots.create({ name: '会议助手', purpose: '帮助准备会议、整理纪要和行动项' }, 'seed-meeting').bot;
// No folder granted: the plan form's empty state. Same request as seed.mts, so both seeds can share a data directory.
const research = bots.create({ name: '研究助手', purpose: '整理项目资料、提取来源与待核问题' }, 'seed-research').bot;
const now = new Date().toISOString();
const user = 'synthetic@example.test';
store.put('connector-install', 'imap', {
  connectorId: 'imap', account: { login: `${user} · 127.0.0.1` }, status: 'connected', manifestVersion: 1,
  settings: { host: '127.0.0.1', port: '1', user }, installedAt: now, updatedAt: now,
});
writeFileSync(join(dir, CONNECTOR_CREDENTIALS_FILE), JSON.stringify({ imap: { type: 'api_key', key: 'synthetic-not-a-password' } }));
store.put('connector-grant', `${meeting.botId}:imap`, {
  botId: meeting.botId, connectorId: 'imap', resources: ['INBOX', 'Reports'], titles: { INBOX: '收件箱', Reports: 'Reports' },
  updatedAt: now,
});
const routine = (id: string, fields: Record<string, unknown>) =>
  store.put('bot-routine', id, { id, botId: meeting.botId, revision: 1, paused: false, createdAt: now, updatedAt: now, ...fields });
routine('seed-mail-minutes', {
  name: '会议纪要', prompt: '把新到的会议邮件整理成纪要：决策、待办、待核分开写',
  schedule: { kind: 'once', at: now }, trigger: { source: 'imap', mailbox: 'INBOX', to: '+minutes' },
});
routine('seed-mail-client', {
  name: '客户来信', prompt: '客户来信时先列出问题和需要回复的点',
  schedule: { kind: 'once', at: now }, trigger: { source: 'imap', mailbox: 'Archive', from: 'client.example' },
  paused: true, revision: 2, lastError: '邮箱文件夹「Archive」已不再授权给这个助手，计划已暂停；重新授权后再恢复',
});
const standup: RoutineSchedule = { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], times: ['09:30'] };
routine('seed-standup', {
  name: '每日站会', prompt: '准备站会要点', schedule: standup, nextRunAt: nextOccurrence(standup, Date.now()),
});
console.log(JSON.stringify({ meeting: meeting.botId, research: research.botId }));
store.close();
