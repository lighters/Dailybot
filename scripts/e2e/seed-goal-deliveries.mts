import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
import { CHAT_PAGE_MAX } from '../../src/contracts/domain.js';

// Synthetic dates model a late edit to the previous week's deliverable, not another weekly run.
const dir = realpathSync(process.argv[2]!);
const inside = relative(realpathSync(tmpdir()), dir);
assert(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
const app = await openApplication({ dataDir: dir, testSimulation: true, delayMs: 60_000 });
app.workspace.close();
try {
  assert.equal(app.models.selection().mode, 'simulation');
  const owner = app.bots.create({ name: '项目秘书', purpose: '整理周会决定' }, 'secretary').bot;
  const botId = owner.botId;
  const other = app.bots.create({ name: '研究助手', purpose: '查资料' }, 'other').bot.botId;
  for (let index = 1; index <= 8; index++) {
    app.workspace.addLibrary(other, { title: `研究资料 ${index}`, content: `研究记录 ${index}`, requestId: `note-${index}` });
  }
  const group = app.groups.create({
    name: '项目例会', memberBotIds: [botId, other],
    requestId: 'team',
  });
  const create = (key: string) => app.workspace.createRoutine(botId, {
    name: '每周上线评审', intervalMinutes: 60, prompt: '整理一份会议纪要，说明上线时间与负责人', requestId: key, saveResults: true,
  });
  const plan = create('weekly');
  const sameName = create('same-name');
  const made = app.goals.create({
    botId, title: '跟进产品上线', doneWhen: '上线验收通过', deliverable: '每周一份评审纪要',
    nextStep: '核对负责人和上线日期', sourceTaskId: 'start',
  }, 'weekly-goal');
  const linked = app.goals.link(made.goalId, made.revision, plan.id, true);
  const goal = app.goals.link(linked.goalId, linked.revision, sameName.id, true);
  const issue = (index: number, text: string, routine = plan) => {
    const task = app.workspace.runRoutineNow(botId, routine.id, `run-${index}`);
    app.tasks.patch(task.taskId, { createdAt: new Date(Date.UTC(2026, 10, index, 1)).toISOString() });
    app.tasks.finish(task.taskId, 'succeeded', `# 上线评审纪要\n\n## 决定\n\n${text}\n\n## 待核\n\n验收数据待补。`);
    return app.deliverables.forTask(task.taskId)!;
  };
  const first = issue(2, '定在周五。负责人待定。');
  const second = issue(9, '改到下周二。\n林宁负责验收。');
  const prompt = '请修改这份会议纪要，补上负责人';
  const revision = app.tasks.send(botId, prompt, 'revise-first', { pageReference: { id: first.id, version: first.version } });
  app.tasks.patch(revision.taskId, { createdAt: '2026-11-10T01:00:00.000Z' });
  const revised = app.pages.publish(revision.taskId, {
    instruction: prompt, title: '上线评审纪要',
    content: '# 上线评审纪要\n\n## 决定\n\n定在周五。\n林宁负责验收。\n\n## 待核\n\n验收数据待补。',
  });
  app.tasks.finish(revision.taskId, 'succeeded', '已补充人选。');
  const failure = app.workspace.runRoutineNow(botId, plan.id, 'failed');
  app.tasks.patch(failure.taskId, { createdAt: '2026-11-11T01:00:00.000Z' });
  app.tasks.finish(failure.taskId, 'failed', undefined, '没有取得新材料');
  const unrelated = issue(12, '同名计划内的另一项决定。', sameName);
  const last = issue(16, '改到下周二。\n林宁负责验收。');
  const standalone = app.workspace.createRoutine(botId, {
    name: '每周更新验收进展', requestId: 'standalone', intervalMinutes: 60, prompt: '总结本周项目验收进展', saveResults: true,
  });
  const weekly = (day: number, heading: string, progress: string) => {
    const task = app.workspace.runRoutineNow(botId, standalone.id, `weekly-${day}`);
    app.tasks.patch(task.taskId, { createdAt: new Date(Date.UTC(2026, 10, day, 1)).toISOString() });
    app.tasks.finish(task.taskId, 'succeeded', `# ${heading}\n\n## 项目验收\n\n${progress}\n\n王珂负责汇总。`);
    assert.equal(task.goalAssignment, undefined);
    return app.deliverables.forTask(task.taskId)!;
  };
  const prior = weekly(13, '验收周报', '已确认 8 项，待核对 4 项。');
  const current = weekly(20, '验收周报', '已确认 11 项，待核对 1 项。');
  const extra = app.tasks.send(botId, prompt, 'revise-this', { pageReference: { id: current.id, version: current.version } });
  const update = app.pages.publish(extra.taskId, {
    instruction: prompt, title: '验收周报 · 更新', content: '# 验收周报\n\n## 项目验收\n\n12 项全部确认。\n\n王珂负责汇总。',
  });
  app.tasks.finish(extra.taskId, 'succeeded', '已更新验收周报。');
  app.deliverables.setSaved(app.tasks.get(extra.taskId), true);
  app.store.transaction(() => {
    for (let i = 0; i <= CHAT_PAGE_MAX; i++) app.store.message(botId, 'assistant', `无关旧消息 ${i}`);
  });
  console.log(JSON.stringify({
    botId, other, owner: owner.name, groupName: group.name, goalTitle: goal.title, goalId: goal.goalId,
    first, revised, second, last, unrelated, failed: failure.taskId, limit: CHAT_PAGE_MAX,
    standalone: standalone.name, prior, current, update,
  }));
} finally {
  await app.close();
}
