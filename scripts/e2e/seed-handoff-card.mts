import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { ProposalService } from '../../src/tasks/proposals.js';
const dir = process.argv[2];
// Synthetic data must never land in the service's own directories (the shared one or any environment under it).
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-handoff-card.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const main = bots.list().find(b => b.isMain)!;
const researcher = bots.create({ name: '小研', purpose: '整理资料（合成）' }, 'seed-card-researcher').bot;
const editor = bots.create({ name: '小会', purpose: '准备会议（合成）' }, 'seed-card-editor').bot;
// The card a live model would make when the user did not name the assistants; Faux never proposes one.
const prompt = '下周评审会要用的资料整理一下，再出一份会议提纲（合成验收）';
const task = tasks.send(main.botId, prompt, 'seed-handoff-card');
tasks.finish(task.taskId, 'succeeded', '可以交给小研整理资料、小会准备提纲，请在卡片上确认。');
new ProposalService(store).create({
  runId: task.runId, taskId: task.taskId, botId: main.botId, tool: 'delegate_to_bot', instruction: '',
  args: { delegations: [{ botId: researcher.botId, objective: '整理评审会资料' }, { botId: editor.botId, objective: '准备会议提纲' }] },
  summary: '交给「小研」整理评审会资料；交给「小会」准备会议提纲',
});
console.log(JSON.stringify({ main: main.botId }));
store.close();
