import { openApplication } from '../../src/app/bootstrap.js';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

// Synthetic records only, before the isolated host starts. Never use a user's data directory.
const dir = process.argv[2];
if (!dir || !resolve(dir).startsWith(`${resolve(tmpdir())}/`)) throw new Error('需要隔离临时目录');
const app = await openApplication({ dataDir: dir, delayMs: 60_000 });
try {
  const bot = app.bots.create({ name: '责任摘要验收', purpose: '持续核对资料和需要用户决定的事项（合成）' }, 'summary-bot').bot;
  const empty = app.bots.create({ name: '摘要空态验收' }, 'summary-empty').bot;
  const source = app.tasks.send(bot.botId, '整理每周进展（合成）', 'summary-source');
  app.tasks.finish(source.taskId, 'succeeded', '# 每周进展（合成）\n\n- 资料有来源\n- 年份待核\n- 等待确认');
  app.deliverables.setSaved(app.tasks.get(source.taskId), true);
  const goal = app.goals.create({
    botId: bot.botId, title: '持续核对项目进展（合成）', doneWhen: '你说停', deliverable: '一页进展',
    nextStep: '核对来源', sourceTaskId: source.taskId,
  }, 'summary-goal');
  const plan = app.workspace.createRoutine(bot.botId, {
    name: '每周核对（合成）', prompt: '核对项目进展', intervalMinutes: 60, requestId: 'summary-plan',
  });
  app.goals.link(goal.goalId, goal.revision, plan.id, true);
  const paused = app.goals.create({
    botId: bot.botId, title: '暂停中的价格观察（合成）', doneWhen: '你说停', deliverable: '价格表',
    nextStep: '等待材料', sourceTaskId: source.taskId,
  }, 'summary-paused');
  app.goals.act(paused.goalId, paused.revision, 'pause');
  const cardTask = app.tasks.send(bot.botId, '确认材料范围（合成）', 'summary-card');
  app.tasks.finish(cardTask.taskId, 'succeeded', '请先确认材料范围。');
  const card = app.proposals.create({
    runId: cardTask.runId, taskId: cardTask.taskId, botId: bot.botId, tool: 'remember',
    args: { content: '只核对公开来源' }, instruction: '记住只核对公开来源', summary: '只核对公开来源（合成）',
  });
  const failed = app.tasks.send(bot.botId, '最近一次核对没有完成（合成）', 'summary-failed');
  app.tasks.patch(failed.taskId, { origin: 'routine', createdAt: new Date(Date.now() + 1000).toISOString() });
  app.tasks.finish(failed.taskId, 'failed', undefined, '合成的模型连接失败', { kind: 'network' });
  console.log(JSON.stringify({ botId: bot.botId, emptyId: empty.botId, cardId: card.proposalId, planId: plan.id }));
} finally {
  await app.close();
}
