import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { openApplication } from '../../src/app/bootstrap.js';

// Synthetic admissions use the real services. A legacy run predates linking and must remain unattributed.
const dir = resolve(process.argv[2] ?? '');
const temporary = [resolve(tmpdir()), '/tmp', '/private/tmp'].some(root => dir.startsWith(`${root}/`));
if (!process.argv[2] || !temporary) throw new Error('Goal progress seed requires a temporary directory');
const app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
app.workspace.close();
const report = '# 合成周报\n\n' + '已整理公开变化、来源与下一步；所有内容仅用于离线界面验收。'.repeat(12);
try {
  const bot = app.bots.create({ name: '持续跟进助手', purpose: '按目标整理每期合成报告' }, 'progress-bot').bot;
  const routine = app.workspace.createRoutine(bot.botId, {
    name: '每周变化摘要', prompt: '整理本期合成周报', intervalMinutes: 60, requestId: 'progress-plan',
  });
  const legacy = app.workspace.runRoutineNow(bot.botId, routine.id, 'legacy-run');
  app.tasks.finish(legacy.taskId, 'succeeded', '这是一条关联目标之前的旧运行，不应猜测归属。');
  const input = {
    botId: bot.botId, doneWhen: '你确认结束', deliverable: '每期一页：变化、来源和下一步',
    nextStep: '先整理第一期给你看', sourceTaskId: legacy.taskId,
  };
  const created = app.goals.create({ ...input, title: '持续跟进产品变化（合成验收）' }, 'progress-goal');
  const goal = app.goals.link(created.goalId, created.revision, routine.id, true);
  const source = app.workspace.runRoutineNow(bot.botId, routine.id, 'saved-run');
  app.tasks.finish(source.taskId, 'succeeded', report);
  const saved = app.deliverables.setSaved(app.tasks.get(source.taskId), true);
  app.workspace.tick(Date.parse(routine.nextRunAt!));
  const scheduled = app.tasks.list(bot.botId).find(task => task.routineExecution?.routineId === routine.id && task.status === 'queued');
  if (!scheduled) throw new Error('Expected a scheduled synthetic admission');
  app.tasks.finish(scheduled.taskId, 'failed', undefined, '合成来源读取失败');
  const cancelled = app.workspace.runRoutineNow(bot.botId, routine.id, 'cancelled-run');
  app.tasks.finish(cancelled.taskId, 'cancelled');
  const revision = app.tasks.send(bot.botId, '请修改这份合成报告文档，补充下一步', 'progress-revision', {
    pageReference: { id: saved.id, version: saved.version },
  });
  app.pages.publish(revision.taskId, { instruction: revision.prompt, title: '合成周报 · 下一步', content: report + '\n\n下一步待核。' });
  app.tasks.finish(revision.taskId, 'succeeded', '已发布合成修订版。');
  const unlinked = app.goals.link(goal.goalId, goal.revision, routine.id, false);
  app.goals.link(goal.goalId, unlinked.revision, routine.id, true);

  const emptyBot = app.bots.create({ name: '历史资料助手', purpose: '保留旧运行与归属未知的边界' }, 'progress-empty-bot').bot;
  const emptyPlan = app.workspace.createRoutine(emptyBot.botId, {
    name: '历史整理计划', prompt: '整理旧期资料', intervalMinutes: 60, requestId: 'progress-empty-plan',
  });
  const old = app.workspace.runRoutineNow(emptyBot.botId, emptyPlan.id, 'old-run');
  app.tasks.finish(old.taskId, 'succeeded', '旧记录有工作，但没有冻结的目标归属。');
  const empty = app.goals.create({ ...input, botId: emptyBot.botId, title: '历史归属待核（合成验收）' }, 'progress-empty-goal');
  app.goals.link(empty.goalId, empty.revision, emptyPlan.id, true);
  console.log(JSON.stringify({
    goalId: goal.goalId, goalTitle: goal.title, botId: bot.botId, routineId: routine.id,
    emptyGoalId: empty.goalId, emptyGoalTitle: empty.title, emptyBotId: emptyBot.botId,
    sourceTaskId: source.taskId, revisionTaskId: revision.taskId, frozenRevision: goal.revision,
  }));
} finally {
  await app.close();
}
