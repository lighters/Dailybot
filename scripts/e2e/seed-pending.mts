import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { ProposalService } from '../../src/tasks/proposals.js';
import { QuestionService } from '../../src/tasks/questions.js';

// R4-07 方向 B：两张等你决定的卡片（一张交办确认、一张提问），在不同的聊天里。参数：临时数据目录；先跑 seed.mts。
const dir = process.argv[2];
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-pending.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const main = bots.list().find(b => b.isMain)!;
const research = bots.list().find(b => b.name === '研究助手')!;
const request = tasks.send(main.botId, '让研究助手整理这周的风险（合成验收）', 'seed-pending-card');
tasks.finish(request.taskId, 'succeeded', '需要你确认交给研究助手。');
const card = new ProposalService(store, bots).create({
  runId: request.runId, taskId: request.taskId, botId: main.botId, tool: 'delegate_to_bot',
  args: { delegations: [{ botId: research.botId, objective: '整理这周的风险' }] },
  instruction: '让研究助手整理这周的风险', summary: '交给「研究助手」：整理这周的风险',
});
const asking = tasks.send(research.botId, '核对发布风险（合成验收）', 'seed-pending-question');
tasks.finish(asking.taskId, 'succeeded', '先确认按哪个版本核对。');
const asked = new QuestionService(store, tasks).ask(asking.taskId, {
  title: '按哪个版本核对', questions: [{ id: 'v', prompt: '核对哪个版本？', kind: 'choice', options: ['本周', '上周'] }],
});
console.log(JSON.stringify({ proposalId: card.proposalId, cardTaskId: request.taskId, question: asked, researchId: research.botId }));
store.close();
