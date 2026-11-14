import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';

const dir = await realpath(resolve(process.argv[2] ?? ''));
assert(dir.startsWith((await realpath(tmpdir())) + sep), 'Error-host fixtures require a temporary data directory');
const app = await openApplication({ dataDir: dir, testSimulation: true });
let seed;
try {
  assert.equal(app.models.selection().mode, 'simulation');
  app.workspace.close();
  const bot = app.bots.create({ name: '审阅助手', purpose: '只读合成界面验收' }, 'error-host-bot').bot;
  const sentence = '本段仅为合成验收材料，用来核对提示出现和关闭时当前阅读位置是否保持。';
  const goal = app.goals.create({ botId: bot.botId, title: '每周整理合成资料', doneWhen: sentence.repeat(4),
    deliverable: sentence.repeat(4), nextStep: sentence.repeat(4), sourceTaskId: 'synthetic-error-host' }, 'error-host-goal');
  const group = app.groups.create({ name: '合成讨论', memberBotIds: [bot.botId], requestId: 'error-host-group' });
  seed = { botId: bot.botId, botName: bot.name, goalTitle: goal.title, groupId: group.groupId };
} finally { await app.close(); }
console.log(JSON.stringify(seed));
