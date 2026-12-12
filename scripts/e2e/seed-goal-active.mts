import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';

const dir = realpathSync(process.argv[2]!);
const inside = relative(realpathSync(tmpdir()), dir);
assert(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
const app = await openApplication({ dataDir: dir, testSimulation: true });
app.workspace.close();
try {
  assert.equal(app.models.selection().mode, 'simulation');
  const bot = app.bots.create({ name: '评审秘书', purpose: '整理每周的评审决定' }, 'bot').bot;
  const cases = [375, 1280, 1920].map(width => {
    const goal = app.goals.create({
      botId: bot.botId, title: `推进评审 · ${width}`, doneWhen: '上线验收完成', deliverable: '周会纪要',
      nextStep: '核对上线时间和负责人', sourceTaskId: `seed-${width}`,
    }, `goal-${width}`);
    const make = (name: string, linked = true) => app.workspace.createRoutine(bot.botId, {
      name, prompt: `整理${name}相关记录`, intervalMinutes: 1440, requestId: `${name}-${width}`, saveResults: true,
      ...(linked ? { goal: { goalId: goal.goalId, expectedRevision: app.goals.get(goal.goalId).revision } } : {}),
    });
    const target = make('上线时间核对');
    const other = make('验收人员安排');
    const outside = make('无关项目计划', false);
    return { width, goal, target, other, outside };
  });
  console.log(JSON.stringify({ cases, botId: bot.botId }));
} finally {
  await app.close();
}
