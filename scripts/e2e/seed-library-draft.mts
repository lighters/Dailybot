import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { ProposalService } from '../../src/tasks/proposals.js';
const dir = process.argv[2];
// Synthetic data must never land in the service's own directories (the shared one or any environment under it).
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-library-draft.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const main = bots.list().find(b => b.isMain)!;
// The card a live model would make with library_write; Faux never calls the tool, so it is seeded here.
const prompt = '把这次周会纪要整理好存到资料里（合成验收）';
const task = tasks.send(main.botId, prompt, 'seed-library-draft');
tasks.finish(task.taskId, 'succeeded', '已生成资料草稿《周会纪要（合成）》，请在卡片里看过后确认保存。');
const result = new ProposalService(store).proposeLibraryWrite(task.taskId, {
  instruction: '把这次周会纪要整理好存到资料里',
  title: '周会纪要（合成）',
  content: '# 周会纪要（合成）\n\n## 决定\n\n- 帮助页周一上线\n- 导出按钮本周修复\n\n## 待办\n\n- 截图（林宁）\n- 上线通知（负责人待核）',
});
console.log(JSON.stringify({ botId: main.botId, taskId: task.taskId, ...result }));
store.close();
