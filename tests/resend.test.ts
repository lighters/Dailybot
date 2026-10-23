import { afterEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { TaskRecord } from '../src/contracts/domain.js';

let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;
afterEach(async () => {
  await server?.close();
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function open() {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-resend-'));
  // Slow enough that the first message is still queued when it is stopped.
  app = await openApplication({ dataDir: dir, delayMs: 60_000 });
  server = await createHttpServer(app);
  const bot = app.bots.create({ name: '资料助手', purpose: '整理资料' }, 'notes').bot;
  return bot;
}

const files = (task: TaskRecord) => (task.libraryContext ?? []).filter(note => note.attachment).map(note => note.content);

test('重新发送带着原消息的附件，不拿走输入框里给下一条准备的文件', async () => {
  const bot = await open();
  const first = await app.library.attach(bot.botId, { requestId: 'f1', fileName: '原文件.txt', content: '原消息的附件' });
  const stopped = app.tasks.send(bot.botId, '按附件整理', 'm-1', { attachmentIds: [first.id] });
  await app.cancelTask(stopped.taskId);
  const pending = await app.library.attach(bot.botId, { requestId: 'f2', fileName: '下一条.txt', content: '给下一条的' });

  const resent = await server.inject({
    method: 'POST', url: `/api/bots/${bot.botId}/messages`,
    payload: { content: '按附件整理', requestId: 'resend-1', resendOf: stopped.taskId },
  });
  expect(resent.statusCode).toBe(202);
  const task = app.tasks.get(resent.json().taskId);
  expect(files(task)).toEqual(['原消息的附件']);
  expect(app.library.attachments(bot.botId).map(a => a.id)).toEqual([pending.id]);
});

test('重新发送只能针对这个助手没有完成的消息，也不能再另带资料', async () => {
  const bot = await open();
  const other = app.bots.create({ name: '别的助手', purpose: 'x' }, 'other').bot;
  const stopped = app.tasks.send(other.botId, '整理', 'm-1');
  await app.cancelTask(stopped.taskId);
  const elsewhere = await server.inject({
    method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: { content: '整理', requestId: 'r-1', resendOf: stopped.taskId },
  });
  expect(elsewhere.statusCode).toBe(404);
  const queued = app.tasks.send(bot.botId, '还在排队', 'm-2');
  const early = await server.inject({
    method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: { content: '还在排队', requestId: 'r-2', resendOf: queued.taskId },
  });
  expect(early.statusCode).toBe(409);
  await app.cancelTask(queued.taskId);
  const pending = await app.library.attach(bot.botId, { requestId: 'f', fileName: 'x.txt', content: 'x' });
  const mixed = await server.inject({
    method: 'POST', url: `/api/bots/${bot.botId}/messages`,
    payload: { content: '还在排队', requestId: 'r-3', resendOf: queued.taskId, attachmentIds: [pending.id] },
  });
  expect(mixed.statusCode).toBe(400);
});
