import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { HandoffService } from '../../src/tasks/handoff.js';
const dir = process.argv[2];
// Synthetic data must never land in the service's own directories (the shared one or any environment under it).
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-delegation-queue.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const handoffs = new HandoffService(store, tasks, bots);
const main = bots.list().find(b => b.isMain)!;
const named = ['小研', '小会', '小核'].map((name, i) => bots.create({ name, purpose: '合成验收' }, `seed-queue-${i}`).bot);
// A request that ended after the first of three named assistants: the other two never started.
const prompt = '让小研整理这次合成资料，再让小会准备会议提纲，最后让小核核对风险';
const parent = tasks.send(main.botId, prompt, 'seed-delegation-queue');
const first = handoffs.admit(parent.taskId, { botId: named[0].botId, objective: '整理这次合成资料' });
tasks.finish(first.taskId, 'succeeded', '合成资料要点：两项决定、三项待办。');
tasks.finish(parent.taskId, 'failed', undefined, '合成：这次回复没有完成');
console.log(JSON.stringify({ main: main.botId, parent: parent.taskId, prompt }));
store.close();
