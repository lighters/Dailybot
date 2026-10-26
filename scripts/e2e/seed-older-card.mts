import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { ProposalService } from '../../src/tasks/proposals.js';

// 2026-10-27: a card in Daily's chat older than the 200 messages the chat loads first, then 120 later turns. Argument:
// a temporary data directory; run seed.mts first.
const dir = process.argv[2];
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-older-card.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const proposals = new ProposalService(store, bots);
tasks.setProposalService(proposals);
const main = bots.list().find(b => b.isMain)!;
const old = tasks.send(main.botId, '记住周会改到周二（合成验收，较早的一条）', 'older-card');
tasks.finish(old.taskId, 'succeeded', '已生成记忆提议，请确认。');
for (let i = 0; i < 120; i++) {
  const later = tasks.send(main.botId, `后续消息 ${i + 1}（合成验收）`, `older-later-${i}`);
  tasks.finish(later.taskId, 'succeeded', `收到第 ${i + 1} 条。`);
}
const card = proposals.listForTask(old.taskId)[0];
console.log(JSON.stringify({ taskId: old.taskId, proposalId: card?.proposalId }));
store.close();
