import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
const dir = process.argv[2];
// Synthetic data must never land in the service's own directories (the shared one or any environment under it).
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({
  mode: 'simulation',
  providerId: 'faux',
  modelId: 'faux-1',
}));
const main = bots.list().find((b) => b.isMain)!;
const meeting = bots.create({ name: '会议助手', purpose: '帮助准备会议、整理纪要和行动项' }, 'seed-meeting').bot;
const research = bots.create({ name: '研究助手', purpose: '整理项目资料、提取来源与待核问题' }, 'seed-research').bot;
// F1-A: creation went through, confirming reply failed.
const create = tasks.send(main.botId, '创建一个名叫合成验收助手的 Bot，职责是整理会议', 'seed-create');
const created = bots.createForTask(create.taskId, { name: '合成验收助手', purpose: '整理会议' });
store.db
  .prepare('INSERT INTO calls(id,run_id,status,created_at,provider,model_id) VALUES(?,?,?,?,?,?)')
  .run('seed-call-1', create.taskId, 'done', new Date().toISOString(), 'synthetic-provider', 'synthetic-model');
tasks.finish(create.taskId, 'failed', undefined, '模型调用预算已用完', { kind: 'budget', stage: 'confirmation' });
// F1-B: hand-over saved, summary reply failed.
const child = tasks.send(research.botId, '整理合成资料的来源', 'seed-child');
tasks.finish(child.taskId, 'succeeded', '## 来源整理\n\n- 来源 A：合成\n- 来源 B：合成\n- 来源 C：合成');
const parent = tasks.send(main.botId, '让「研究助手」负责：整理合成资料的来源', 'seed-parent');
tasks.patch(parent.taskId, {
  delegationResult: { childTaskId: child.taskId, botId: research.botId, botName: research.name },
});
tasks.finish(parent.taskId, 'failed', undefined, 'Connection error.', {
  kind: 'network',
  code: 'ECONNRESET',
  stage: 'summary',
});
// Plain failure without side effects keeps the ordinary recovery card.
const plain = tasks.send(main.botId, '请总结【项目周报】里的三个重点', 'seed-plain');
tasks.finish(plain.taskId, 'failed', undefined, '所有可用模型暂时不可用，请检查模型连接');
// The meeting Bot has one material note before its result, so the result carries a frozen snapshot.
store.put('bot-library', 'seed-note-1', {
  id: 'seed-note-1',
  botId: meeting.botId,
  title: '合成会议记录',
  content: '合成记录：帮助页周一上线，林宁负责；导出按钮报错，周岚负责，10月22日修复，年份待核。',
  createdAt: new Date().toISOString(),
  revision: 1,
});
// F5: a structured result on the meeting Bot.
const work = tasks.send(
  meeting.botId,
  '把下面的会议记录整理成决策和待办。\n\n合成记录：帮助页周一上线，林宁负责；导出按钮报错，周岚负责。',
  'seed-work',
);
tasks.finish(
  work.taskId,
  'succeeded',
  '# 项目晨报（合成）\n\n## 决策\n\n- 帮助页周一上线\n\n## 待办\n\n| 事项 | 负责人 | 期限 |\n|---|---|---|\n| 截图 | 林宁 | 待核 |\n| 导出按钮修复 | 周岚 | 10月22日（年份待核） |\n\n## 待核\n\n- 年份',
);
console.log(
  JSON.stringify({
    main: main.botId,
    meeting: meeting.botId,
    research: research.botId,
    created: created.bot.botId,
    tasks: { create: create.taskId, parent: parent.taskId, plain: plain.taskId, work: work.taskId },
  }),
);
store.close();
