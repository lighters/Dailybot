import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
const directory = await realpath(resolve(process.argv[2] ?? ''));
assert(directory.startsWith((await realpath(tmpdir())) + sep), 'Use a separate temporary directory');
const NAME_LIMIT = 60;
const definitions = [
  { kind: 'exact', name: '目标计划验收助手' },
  { kind: 'zh-long', name: '临床研究与客户关系协同执行及持续跟进工作助手' },
  { kind: 'zh-limit', name: '临床研究与客户关系持续跟进助手'.repeat(4).slice(0, NAME_LIMIT) },
  { kind: 'en-limit', name: 'ClinicalResearchOperationsAssistant'.repeat(2).slice(0, NAME_LIMIT) },
  { kind: 'en-spaced', name: 'Clinical Research and Customer Relationship Assistant' },
];
const app = await openApplication({ dataDir: directory, testSimulation: true });
const cases: {
  kind: string;
  name: string;
  botId: string;
  goalId: string;
  goalTitle: string;
}[] = [];
let dailyId: string;
try {
  assert.equal(app.models.selection().mode, 'simulation');
  app.workspace.close();
  const initial = app.bots.list();
  assert.equal(initial.length, 1);
  dailyId = initial[0]!.botId;
  for (const [index, definition] of definitions.entries()) {
    if (definition.kind.endsWith('limit'))
      assert.equal(definition.name.length, NAME_LIMIT);
    const bot = app.bots.create({ name: definition.name, purpose: '只用合成状态核对名称与聊天定位' }, `owner-${index}`).bot;
    assert.equal(bot.name, definition.name);
    const goal = app.goals.create({
      botId: bot.botId,
      title: `姓名显示验收 ${index}`,
      doneWhen: '用户确认',
      deliverable: '一页纸',
      nextStep: '第一期',
      sourceTaskId: 'synthetic-owner-layout',
    }, `owner-goal-${index}`);
    cases.push({ ...definition, botId: bot.botId, goalId: goal.goalId, goalTitle: goal.title });
  }
}
finally {
  await app.close();
}
console.log(JSON.stringify({ synthetic: true, dailyId, cases }));
