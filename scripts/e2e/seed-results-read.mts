import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';

const dir = await realpath(resolve(process.argv[2] ?? ''));
assert(dir.startsWith((await realpath(tmpdir())) + sep), 'Use temporary synthetic data');
const app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
let seed;
try {
  assert.equal(app.models.selection().mode, 'simulation');
  app.workspace.close();
  const a = app.bots.create({ name: '甲资料助手', purpose: '合成成果读取验收' }, 'results-read-a').bot;
  const b = app.bots.create({ name: '乙资料助手', purpose: '合成成果读取验收' }, 'results-read-b').bot;
  const make = (botId: string, id: string, title: string, saved: boolean) => {
    const task = app.tasks.send(botId, `整理合成材料 ${id}`, id);
    app.tasks.finish(task.taskId, 'succeeded', `# ${title}\n\n- 合成事实一\n- 合成事实二\n- 来源：临时验收夹具`);
    if (saved) app.deliverables.setSaved(app.tasks.get(task.taskId), true);
    return app.deliverables.forTask(task.taskId)!.id;
  };
  const aId = make(a.botId, 'results-read-alpha', 'Alpha 已保存报告', true);
  const bId = make(b.botId, 'results-read-beta', 'Beta 已保存报告', true);
  const candidateId = make(a.botId, 'results-read-candidate', 'Alpha 候选报告', false);
  seed = { a: a.botId, b: b.botId, aId, bId, candidateId, botName: a.name };
} finally {
  await app.close();
}
console.log(JSON.stringify(seed));
