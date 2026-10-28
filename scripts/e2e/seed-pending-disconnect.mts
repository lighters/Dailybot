import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { BotService } from '../../src/bots/service.js';
import { CONNECTOR_CREDENTIALS_FILE } from '../../src/connectors/framework/service.js';
import { ProductStore } from '../../src/storage/product-store.js';

// Review #79 evidence: a GitHub connection the user disconnected whose secret the start could not delete. The
// credentials file is left unreadable, so the host's startup recovery fails the same way and keeps the disconnect.
// Synthetic records only, no token; nothing here reaches a network. Usage: seed-pending-disconnect.mts <empty dir>.
const dir = process.argv[2];
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-pending-disconnect.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const main = bots.list().find(bot => bot.isMain);
if (!main) throw new Error('no main assistant');
const now = new Date().toISOString();
store.put('connector-install', 'github', {
  connectorId: 'github', principalKey: 'github:synthetic-user', connectionRevision: 1,
  account: { login: 'synthetic-user' }, status: 'connected', manifestVersion: 1, installedAt: now, updatedAt: now,
});
store.put('connector-revision', 'github', { revision: 1 });
store.put('connector-grant', `${main.botId}:github`, {
  botId: main.botId, connectorId: 'github', resources: ['acme/widgets'], updatedAt: now,
});
store.put('connector-change', 'github', { kind: 'uninstall', connectionRevision: 1 });
store.close();
writeFileSync(join(dir, CONNECTOR_CREDENTIALS_FILE), '{not json');
console.log(JSON.stringify({ main: main.botId }));
