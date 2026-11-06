import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';

// Only the runner's isolated directory. A long synthetic answer makes reading density and scroll space measurable.
const dir = realpathSync(resolve(process.argv[2]));
const inside = relative(realpathSync(tmpdir()), dir);
assert(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
const store = new ProductStore(join(dir, 'product.sqlite'));
try {
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
  const main = bots.list().find(bot => bot.isMain)!;
  const task = tasks.send(main.botId, '请整理以下合成资料中的进展与待核事项。', 'density-long-answer');
  const paragraph = '这是用于阅读布局验收的合成资料。项目已完成准备工作，负责人和截止时间尚未确认，继续保留待核。';
  const content = '# 项目进展（合成验收）\n\n' + Array.from({ length: 16 }, (_, index) =>
    `## ${index + 1}. 本期进展\n\n${paragraph.repeat(3)}\n\n- 已完成：资料整理。\n- 待核：负责人和截止时间。`).join('\n\n');
  tasks.finish(task.taskId, 'succeeded', content);
  console.log(JSON.stringify({ main: main.botId, task: task.taskId }));
} finally {
  store.close();
}
