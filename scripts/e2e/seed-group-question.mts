import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { QuestionService } from '../../src/tasks/questions.js';
import { GroupChatService } from '../../src/tasks/group-chat.js';

// #28 决定 3（分支方案）：群里主持发出的提问卡。参数：临时数据目录。Faux 不会调用 ask_user，所以卡片在这里预置。
const dir = process.argv[2];
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-group-question.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const groups = new GroupChatService(store, bots, tasks);
const meeting = bots.create({ name: '会议助手', purpose: '整理会议纪要' }, 'seed-gq-meeting').bot;
const group = groups.create({ name: '提问验收组', memberBotIds: [meeting.botId], requestId: 'seed-gq-group' });
const asked = groups.send(group.groupId, { content: '帮我整理这周的进展（合成验收）', clientRequestId: 'seed-gq-message' });
tasks.finish(asked.taskId, 'succeeded', '整理前需要先确认范围，请在下面的卡片里回答。');
const result = new QuestionService(store, tasks).ask(asked.taskId, {
  title: '整理前需要确认',
  questions: [{ id: 'week', prompt: '整理哪一周？', kind: 'choice', options: ['本周', '上周'] }],
});
console.log(JSON.stringify({ groupId: group.groupId, taskId: asked.taskId, ...result }));
store.close();
