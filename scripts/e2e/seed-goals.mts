import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { GoalService } from '../../src/goals/service.js';
import { WorkspaceService } from '../../src/bots/workspace.js';

// R7-01 direction A: three goals, going, paused and done, as confirmed goal cards would leave them. Faux never
// calls propose_goal, so they are written here. Argument: a temporary data directory; run seed.mts first.
const dir = process.argv[2];
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-goals.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const goals = new GoalService(store, bots, new WorkspaceService(store, tasks, bots));
const research = bots.list().find(b => b.name === '研究助手')!;
const asked = tasks.send(research.botId, '帮我持续跟进 AI 编程助手的进展，每周一出一页纸（合成验收）', 'seed-goal-1');
tasks.finish(asked.taskId, 'succeeded', '已生成目标提议，点“创建目标”后开始。');
const going = goals.create({
  botId: research.botId, title: '跟进 AI 编程助手的进展（合成）', doneWhen: '你说停，或到 12 月 31 日',
  deliverable: '每周一页纸：本周变化、对你的影响、来源', nextStep: '先做第 1 期给你看', sourceTaskId: asked.taskId,
}, 'seed-goal-1');
const paused = goals.create({
  botId: research.botId, title: '竞品定价观察（合成）', doneWhen: '找到三家的公开价格', deliverable: '一张对比表',
  nextStep: '等你确认要看哪三家', sourceTaskId: asked.taskId,
}, 'seed-goal-2');
goals.act(paused.goalId, paused.revision, 'pause');
const done = goals.create({
  botId: research.botId, title: '整理三家云厂商的降价（合成）', doneWhen: '三家都写完', deliverable: '一页摘要',
  nextStep: '无', sourceTaskId: asked.taskId,
}, 'seed-goal-3');
goals.act(done.goalId, done.revision, 'complete');
const plan = new WorkspaceService(store, tasks, bots).applyRoutineAction(research.botId, {
  action: 'create', name: '每周一页纸（合成）', prompt: '整理本周 AI 编程助手的变化',
  schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1], times: ['09:00'] },
}, 'seed-goal-plan');
console.log(JSON.stringify({ goalId: going.goalId, pausedId: paused.goalId, botId: research.botId, routineId: plan.routineId }));
store.close();
