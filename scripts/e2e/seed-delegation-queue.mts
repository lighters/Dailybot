import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { HandoffService } from '../../src/tasks/handoff.js';

const rawDir = process.argv[2];
if (!rawDir) {
  console.error('seed-delegation-queue.mts 需要传入临时目录路径');
  process.exit(2);
}
const dir = realpathSync(resolve(rawDir));
const inside = relative(realpathSync(tmpdir()), dir);
// Synthetic data must never land in the service's own directories or anywhere outside OS temp.
if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
  console.error('seed-delegation-queue.mts 只能写入临时目录，不能写入用户数据目录');
  process.exit(2);
}

const store = new ProductStore(join(dir, 'product.sqlite'));
try {
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
  const handoffs = new HandoffService(store, tasks, bots);
  const main = bots.list().find(b => b.isMain);
  assert(main, 'main assistant must exist');
  const named = ['小研', '小会', '小核'].map((name, i) => bots.create({ name, purpose: '合成验收' }, `seed-queue-${i}`).bot);
  // Real handoffs.admit for the first child, then settled manually to model a request ending after the first assistant.
  const prompt = '让小研整理这次合成资料，再让小会准备会议提纲，最后让小核核对风险';
  const parent = tasks.send(main.botId, prompt, 'seed-delegation-queue');
  const first = handoffs.admit(parent.taskId, { botId: named[0].botId, objective: '整理这次合成资料' });
  tasks.finish(first.taskId, 'succeeded', '合成资料要点：两项决定、三项待办。');
  tasks.finish(parent.taskId, 'failed', undefined, '合成：这次回复没有完成');

  const savedParent = tasks.get(parent.taskId);
  const savedChild = tasks.get(first.taskId);
  const children = handoffs.children(parent.taskId);
  assert.equal(savedParent.status, 'failed');
  assert.equal(savedChild.status, 'succeeded');
  assert.equal(children.length, 1);
  assert.equal(children[0].taskId, first.taskId);
  assert.deepEqual(savedParent.plannedDelegations, named.map(bot => ({ botId: bot.botId, botName: bot.name })));
  assert.deepEqual(savedParent.delegations, [{ childTaskId: first.taskId, botId: named[0].botId, botName: named[0].name }]);
  for (const unstarted of named.slice(1)) {
    assert.equal(tasks.list(unstarted.botId).length, 0);
  }
  console.log(JSON.stringify({
    main: main.botId,
    parent: parent.taskId,
    child: first.taskId,
    named: named.map(bot => ({ botId: bot.botId, name: bot.name })),
    prompt,
  }));
} finally {
  store.close();
}
