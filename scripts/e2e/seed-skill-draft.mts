import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { ProposalService } from '../../src/tasks/proposals.js';
const dir = process.argv[2];
// Synthetic data must never land in the service's own directories (the shared one or any environment under it).
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-skill-draft.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const main = bots.list().find(b => b.isMain)!;
// The card a live model would make with propose_skill; Faux never calls the tool, so it is seeded here.
const prompt = '把刚才的晨报做法存成技能（合成验收）';
const task = tasks.send(main.botId, prompt, 'seed-skill-draft');
tasks.finish(task.taskId, 'succeeded', '已生成技能草稿《项目晨报（合成）》，请在卡片里看过后确认保存。');
const result = new ProposalService(store).proposeSkill(task.taskId, {
  instruction: '把刚才的晨报做法存成技能',
  name: '项目晨报（合成）',
  whenToUse: '用户要每日项目晨报或进展汇总时',
  body: '1. 列出昨天以来的变化\n2. 风险单列\n3. 待办写负责人和期限，缺的写“待核”',
});
console.log(JSON.stringify({ botId: main.botId, taskId: task.taskId, ...result }));
store.close();
