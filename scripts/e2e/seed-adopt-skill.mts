import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';

const dir = realpathSync(process.argv[2]);
const inside = relative(realpathSync(tmpdir()), dir);
assert(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
const app = await openApplication({ dataDir: dir, testSimulation: true });
try {
  assert.equal(app.models.selection().mode, 'simulation');
  app.dispatcher.stop();
  const botId = app.bots.list().find(bot => bot.isMain)!.botId;
  const results = ['模拟样例', '第一周', '第二周', '第三周'].map((title, index) => {
    const task = app.tasks.send(botId, `汇总${title}进展（合成验收，内部代号 QX-17）`, 'seed-adopt-' + index);
    // These are local fixtures with the provenance shape of both branches. Never dispatch a model request.
    if (index) app.tasks.patch(task.taskId, { model: { mode: 'chatgpt', modelId: 'synthetic', providerId: 'synthetic' } });
    const content = [
      '# ' + title, '## 进展', '- 已完成合成项目 QX-17 的初稿校对。',
      '## 风险', '- 联系人周一鸣的反馈待确认。', '## 下一步', '- 收到确认后更新联系人表。',
    ].join('\n');
    app.tasks.finish(task.taskId, 'succeeded', content);
    const d = app.deliverables.setSaved(app.tasks.get(task.taskId), true);
    return { id: d.id, title };
  });
  console.log(JSON.stringify({ botId, results }));
} finally {
  await app.close();
}
