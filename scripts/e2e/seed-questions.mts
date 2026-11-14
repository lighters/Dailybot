import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { QuestionService } from '../../src/tasks/questions.js';

const raw = process.argv[2];
assert(raw, 'seed-questions.mts 需要临时目录');
const dir = realpathSync(resolve(raw));
const inside = relative(realpathSync(tmpdir()), dir);
assert(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside), '只能写入临时目录');
const store = new ProductStore(join(dir, 'product.sqlite'));
try {
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
  const main = bots.list().find(bot => bot.isMain)!;
  const questions = new QuestionService(store, tasks);
  const make = (run: string) => {
    const asked = tasks.send(main.botId, `帮我准备周会议程（合成验收 ${run}）`, `seed-question-${run}`);
    tasks.finish(asked.taskId, 'succeeded', '需要先确认会议日期和重点，请在下面的卡片里回答。');
    const result = questions.ask(asked.taskId, {
      title: '准备议程前需要确认',
      questions: [
        { id: 'date', prompt: '周会是哪一天？', kind: 'choice', options: ['周一', '周三', '周五'] },
        { id: 'goal', prompt: '这次会议的重点是什么？', kind: 'text' },
      ],
    });
    return { botId: main.botId, taskId: asked.taskId, ...result };
  };
  const run = process.argv[3];
  if (run) console.log(JSON.stringify(make(run)));
  else {
    // Each viewport answers a separate pending card; the legacy top-level fields still name the desktop card.
    const desktop = make('desktop');
    console.log(JSON.stringify({ ...desktop, desktop, phone: make('phone') }));
  }
} finally {
  store.close();
}
