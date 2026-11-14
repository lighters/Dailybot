import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
const directory = await realpath(resolve(process.argv[2] ?? ''));
assert(directory.startsWith((await realpath(tmpdir())) + sep), 'Goal receipt fixtures require a temporary data directory');
const app = await openApplication({ dataDir: directory, testSimulation: true });
const cases = [];
try {
  assert.equal(app.models.selection().mode, 'simulation');
  app.workspace.close();
  const definitions = [1280, 1920, 375].flatMap(width =>
    ['pause', 'resume', 'link', 'unlink'].flatMap(action =>
      ['pending', '503'].map(mode => ({ width, action, mode }))));
  definitions.push(...['pause', 'link'].flatMap(action => ['reject', 'unknown', 'late-ack'].map(mode => ({ width: 1280, action, mode }))));
  definitions.push(
    { width: 1280, action: 'pause', mode: 'arming' },
    { width: 1280, action: 'pause', mode: 'next-post' },
    { width: 1280, action: 'link', mode: 'next-post' });
  for (const [index, definition] of definitions.entries()) {
    const name = `目标回执-${index}-${definition.action}-${definition.mode}`;
    const bot = app.bots.create({ name, purpose: '仅合成目标回执验证' }, `goal-receipt-bot-${index}`).bot;
    let goal = app.goals.create({ botId: bot.botId, title: name, doneWhen: '合成验收结束', deliverable: '合成状态',
      nextStep: '等待明确操作', sourceTaskId: 'synthetic-goal-receipt' }, `goal-receipt-goal-${index}`);
    const plan = app.workspace.createRoutine(bot.botId, { name: `合成计划-${index}`, prompt: '仅合成验证，不执行外部操作',
      intervalMinutes: 43200, requestId: `goal-receipt-plan-${index}` });
    if (definition.action === 'resume')
      goal = app.goals.act(goal.goalId, goal.revision, 'pause');
    if (definition.action === 'unlink')
      goal = app.goals.link(goal.goalId, goal.revision, plan.id, true);
    cases.push({ ...definition, name, goalId: goal.goalId, botId: bot.botId, routineId: plan.id });
  }
}
finally {
  await app.close();
}
console.log(JSON.stringify({ synthetic: true, cases }));
