import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { SkillService } from '../../src/skills/service.js';
import { BotCapabilityService } from '../../src/bots/capabilities.js';

// R2-16 evidence: synthetic grants for Settings → 权限. Connector installs are written as records with no token, which
// is enough for the overview and for a revoke (narrowing a grant never asks the service); nothing here reaches a network.
const dir = process.argv[2];
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-permissions.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const skills = new SkillService(store, bots);
const capabilities = new BotCapabilityService(store, bots);
const main = bots.list().find(b => b.isMain)!;
const meeting = bots.create({ name: '会议助手', purpose: '帮助准备会议、整理纪要和行动项' }, 'seed-meeting').bot;
const research = bots.create({ name: '研究助手', purpose: '整理项目资料、提取来源与待核问题' }, 'seed-research').bot;
const now = new Date().toISOString();
const install = (connectorId: string, login: string, status: 'connected' | 'needs_reauth') =>
  store.put('connector-install', connectorId, {
    connectorId, account: { login }, status, manifestVersion: 1, installedAt: now, updatedAt: now,
  });
install('github', 'synthetic-user', 'connected');
install('feishu', 'synthetic-app', 'connected');
install('imap', 'synthetic@example.test', 'needs_reauth');
// GitHub's grant is written the way records were before titles were kept (no titles: the pages show the id); the
// Feishu grant carries the titles saved when it was granted, and mixes a chat (可读写) with a document (可读取).
const grant = (botId: string, connectorId: string, resources: string[], titles?: Record<string, string>) =>
  store.put('connector-grant', `${botId}:${connectorId}`, {
    botId, connectorId, resources, ...(titles ? { titles } : {}), updatedAt: now,
  });
grant(main.botId, 'github', ['acme/widgets', 'acme/handbook']);
const doc = 'page:doxcnSyntheticWeeklyReport0';
grant(meeting.botId, 'feishu', ['chat:oc_synthetic_weekly', doc], {
  'chat:oc_synthetic_weekly': '群 · 项目周会群',
  [doc]: '文档 · 项目周报',
});
grant(meeting.botId, 'imap', ['INBOX']);
const weekly = skills.create({ name: '项目周报', whenToUse: '要写项目周报时', body: '1. 列出变化\n2. 风险单列', requestId: 'seed-s1' });
const minutes = skills.create({ name: '会议纪要', whenToUse: '整理会议记录时', body: '决策、待办、待核分开写', requestId: 'seed-s2' });
skills.setForBot(main.botId, [weekly.skillId], 0);
skills.setForBot(meeting.botId, [minutes.skillId], 0);
// The research assistant has web reading turned off and nothing else: its group shows the empty line.
capabilities.update(research.botId, 0, { web: false });
console.log(JSON.stringify({ main: main.botId, meeting: meeting.botId, research: research.botId }));
store.close();
