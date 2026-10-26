import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { ProposalService } from '../../src/tasks/proposals.js';
const dir = process.argv[2];
// Synthetic data must never land in the service's own directories (the shared one or any environment under it).
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-profile-proposal.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const bot = bots.create({ name: '周报助手（合成）', purpose: '整理每周项目周报\n列出本周完成、风险和下周计划\n附上全部会议记录原文' }, 'seed-profile').bot;
// The card a live model would make with propose_profile_change; Faux never calls the tool, so it is seeded here.
const prompt = '以后周报先写结论，再列细节，不用附会议记录原文（合成验收）';
const task = tasks.send(bot.botId, prompt, 'seed-profile-proposal');
tasks.finish(task.taskId, 'succeeded', '已生成职责修改提议，点“更新职责”后生效。');
const result = new ProposalService(store, bots).proposeProfileChange(task.taskId, {
  instruction: '以后周报先写结论，再列细节，不用附会议记录原文',
  purpose: '整理每周项目周报\n周报先写一段结论，再列细节\n列出本周完成、风险和下周计划',
  reason: '你要求周报先写结论',
});
console.log(JSON.stringify({ botId: bot.botId, taskId: task.taskId, ...result }));
store.close();
