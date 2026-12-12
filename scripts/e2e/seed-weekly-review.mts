import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
import type { Deliverable } from '../../src/contracts/deliverable.js';

// Synthetic meeting notes, with different chat receipts, document titles, and revisions.
const dir = realpathSync(process.argv[2]!);
const inside = relative(realpathSync(tmpdir()), dir);
assert(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
const app = await openApplication({ dataDir: dir, testSimulation: true, delayMs: 60_000 });
app.workspace.close();
try {
  assert.equal(app.models.selection().mode, 'simulation');
  const owner = app.bots.create({ name: '项目秘书', purpose: '整理周会纪要，核对决定与下一步' }, 'weekly-owner').bot;
  const other = app.bots.create({ name: '产品助手', purpose: '跟进产品体验' }, 'weekly-other').bot;
  const group = app.groups.create({
    name: '产品例会', memberBotIds: [owner.botId, other.botId], requestId: 'weekly-group',
  });
  for (let i = 1; i <= 8; i++) {
    app.workspace.addLibrary(owner.botId, { title: `评审记录 ${i}`, content: `第 ${i} 项决定`, requestId: `record-${i}` });
    app.workspace.addLibrary(other.botId, { title: `草稿资料 ${i}`, content: `仅原助手使用 ${i}`, requestId: `other-note-${i}` });
  }
  const publish = (key: string, title: string, content: string, previous?: Deliverable) => {
    const prompt = previous ? '请修改这份会议纪要，写明负责人' : '请生成一份会议纪要，先写决定，再列下一步';
    const task = app.tasks.send(owner.botId, prompt, key, previous
      ? { pageReference: { id: previous.id, version: previous.version } } : {});
    const document = app.pages.publish(task.taskId, { instruction: prompt, title, content: `# ${title}\n\n${content}` });
    app.tasks.finish(task.taskId, 'succeeded', '已整理，可以打开查看。');
    return document;
  };
  const first = publish('first', '上线评审纪要', '## 决定\n\n周五上线。\n\n## 下一步\n\n负责人待定。');
  const amended = publish('amended', '上线评审纪要 · 补充负责人', '## 决定\n\n周五上线。\n\n## 下一步\n\n林宁跟进验收。', first);
  const goal = app.goals.create({
    botId: owner.botId, title: '跟进上线评审', doneWhen: '完成上线验收', deliverable: '每周更新上线计划与待核项',
    nextStep: '整理评审结论', sourceTaskId: first.taskId,
  }, 'weekly-goal');
  const related = (id: string, title: string, botId: string, deliverable: string) => app.goals.create({
    botId, title, doneWhen: '确认相关事项', deliverable, nextStep: '确认工作安排', sourceTaskId: id,
  }, id);
  const twin = related('same-title', goal.title, owner.botId, '准备演示数据');
  const foreign = related('foreign', '核对产品成本', other.botId, '成本对账');
  const hold = related('hold', '整理暂停的事项', owner.botId, '核对事项');
  app.goals.act(hold.goalId, hold.revision, 'pause');
  const settled = related('settled', '跟进已结束的事项', owner.botId, '核对事项');
  app.goals.act(settled.goalId, settled.revision, 'end');
  console.log(JSON.stringify({
    owner: owner.botId, other: other.botId, ownerName: owner.name, groupName: group.name, first, amended,
    goalId: goal.goalId, goalTitle: goal.title, deliverable: goal.deliverable, twin, foreign, hold, settled,
  }));
} finally {
  await app.close();
}
