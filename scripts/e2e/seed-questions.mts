import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { QuestionService } from '../../src/tasks/questions.js';
const dir = process.argv[2];
// Synthetic data must never land in the service's own directories (the shared one or any environment under it).
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-questions.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const main = bots.list().find(b => b.isMain)!;
// The card a live model would make with ask_user; Faux never calls the tool, so it is seeded here.
const run = process.argv[3] ?? '1';
const asked = tasks.send(main.botId, `帮我准备周会议程（合成验收 ${run}）`, `seed-question-${run}`);
tasks.finish(asked.taskId, 'succeeded', '需要先确认会议日期和重点，请在下面的卡片里回答。');
const result = new QuestionService(store, tasks).ask(asked.taskId, {
  title: '准备议程前需要确认',
  questions: [
    { id: 'date', prompt: '周会是哪一天？', kind: 'choice', options: ['周一', '周三', '周五'] },
    { id: 'goal', prompt: '这次会议的重点是什么？', kind: 'text' },
  ],
});
console.log(JSON.stringify({ botId: main.botId, taskId: asked.taskId, ...result }));
store.close();
