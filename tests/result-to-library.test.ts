import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { DeliverableCard } from '../web/src/Deliverable';
import type { TaskRecord } from '../src/contracts/domain';

// R2-09 step 1: a result can go into the Library as a note that names where it came from, so later tasks and
// plans can use it as a source; saving twice does not make a second copy.
type Fixture = { dir: string; app: Application; server: Awaited<ReturnType<typeof createHttpServer>> };
const fixtures: Fixture[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.server.close();
    await f.app.close();
    rmSync(f.dir, { recursive: true, force: true });
  }
});
const REPORT = '# 周会纪要\n\n## 决定\n\n- 帮助页周一上线\n- 导出按钮本周修复\n\n## 待办\n\n- 截图（林宁）\n- 上线通知（待定）';

async function setup(replies: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-result-library-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  const tasks = new TaskService(store, bots, 12, 0);
  const bot = bots.create({ name: '会议助手', purpose: '整理纪要' }, 'bot').bot;
  const taskIds = replies.map((reply, i) => {
    const task = tasks.send(bot.botId, `整理第 ${i + 1} 份`, `seed-${i}`);
    tasks.finish(task.taskId, 'succeeded', reply);
    return task.taskId;
  });
  store.close();
  const app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  const server = await createHttpServer(app);
  fixtures.push({ dir, app, server });
  const save = (taskId: string) =>
    server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/library/from-result`, payload: { taskId } });
  return { app, server, bot, taskIds, save };
}

test('a result saved to the Library becomes a note that names the result, and saving again keeps one copy', async () => {
  const { app, bot, taskIds, save } = await setup([REPORT]);
  const saved = await save(taskIds[0]!);
  expect(saved.statusCode, saved.body).toBe(201);
  expect(saved.json()).toMatchObject({
    title: '周会纪要', content: REPORT, fromResult: { taskId: taskIds[0], version: 1 }, revision: 1,
  });
  expect(saved.json().fileName).toMatch(/^周会纪要-\d{8}\.md$/u);
  const again = await save(taskIds[0]!);
  expect(again.statusCode).toBe(200);
  expect(again.json().id).toBe(saved.json().id);
  expect(app.workspace.details(bot.botId, { environment: 'test' }).library).toHaveLength(1);
  // Deleted from the Library, it can be saved again.
  app.library.delete(bot.botId, saved.json().id);
  expect((await save(taskIds[0]!)).statusCode).toBe(201);
});

test('a result deleted and saved again never rewrites the text an earlier task froze, and the next task sees the note', async () => {
  const { app, bot, taskIds, save } = await setup([REPORT]);
  const first = (await save(taskIds[0]!)).json();
  app.library.update(bot.botId, first.id, 1, { title: '周会纪要', content: '第一次修改' });
  const frozen = app.tasks.send(bot.botId, '按纪要准备议程', 'uses-v2');
  expect(frozen.librarySnapshot).toContainEqual(expect.objectContaining({ noteId: first.id, revision: 2 }));
  app.library.delete(bot.botId, first.id);
  const again = (await save(taskIds[0]!)).json();
  expect(again.revision).toBeGreaterThan(2);
  app.library.update(bot.botId, again.id, again.revision, { title: '周会纪要', content: '第二次修改' });
  const rev2 = app.store.get<{ content: string }>('bot-library-rev', `${first.id}:2`);
  expect(rev2?.content).toBe('第一次修改');
});

test('only a finished result of this assistant can be saved, and one over the note limit is refused clearly', async () => {
  const long = `# 长报告\n\n${'内容'.repeat(6_100)}`;
  const { app, save, server, taskIds } = await setup(['好的，收到。', long]);
  const chat = await save(taskIds[0]!);
  expect(chat.statusCode).toBe(409);
  expect(chat.json().error).toContain('不是成果');
  const tooLong = await save(taskIds[1]!);
  expect(tooLong.statusCode).toBe(400);
  expect(tooLong.json().error).toContain('下载 Markdown');
  const other = await server.inject({ method: 'POST', url: '/api/bots/someone-else/library/from-result', payload: { taskId: taskIds[1] } });
  expect(other.statusCode).toBe(404);
  const main = app.bots.list().find(b => b.isMain)!;
  const wrongBot = await server.inject({
    method: 'POST', url: `/api/bots/${main.botId}/library/from-result`, payload: { taskId: taskIds[1] },
  });
  expect(wrongBot.statusCode).toBe(404);
});

test('the result card offers 存入资料, and once saved says so instead', () => {
  const task = {
    taskId: 't1', botId: 'b1', runId: 'r1', prompt: '整理', status: 'succeeded', response: REPORT,
    delayMs: 0, createdAt: '2026-10-21T01:00:00.000Z', updatedAt: '2026-10-21T01:00:00.000Z',
  } as unknown as TaskRecord;
  const deliverable = { id: 'dlv:t1', botId: 'b1', taskId: 't1', title: '周会纪要', version: 1, rootId: 'dlv:t1', createdAt: task.createdAt };
  // Without a result record (older replies) the server would refuse, so the card does not offer it.
  expect(renderToStaticMarkup(createElement(DeliverableCard, { task, onSaveToLibrary() {} }))).not.toContain('存入资料');
  const offer = renderToStaticMarkup(createElement(DeliverableCard, { task, deliverable, onSaveToLibrary() {} }));
  expect(offer).toContain('存入资料');
  const done = renderToStaticMarkup(createElement(DeliverableCard, { task, savedToLibrary: true, onSaveToLibrary() {} }));
  expect(done).toContain('已存入资料');
  expect(done).not.toContain('>存入资料<');
});
