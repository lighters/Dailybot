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
  app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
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

test('只有普通单聊消息能重新发送：计划运行、交办子任务、已保存操作的消息都拒绝', async () => {
  const bot = await open();
  const stoppedAs = async (fields: Partial<TaskRecord>, requestId: string) => {
    const task = app.tasks.send(bot.botId, '整理', requestId);
    await app.cancelTask(task.taskId);
    app.tasks.patch(task.taskId, fields);
    return server.inject({
      method: 'POST', url: `/api/bots/${bot.botId}/messages`,
      payload: { content: '整理', requestId: `r-${requestId}`, resendOf: task.taskId },
    });
  };
  expect((await stoppedAs({ origin: 'routine' }, 'a')).statusCode).toBe(404);
  expect((await stoppedAs({ origin: 'delegation', parentTaskId: 'p' }, 'b')).statusCode).toBe(404);
  const created = await stoppedAs({ createdBotId: 'x' }, 'c');
  expect(created.statusCode).toBe(409);
  expect(created.json().error).toContain('重试回复');
  expect((await stoppedAs({ delegations: [{ childTaskId: 'c1', botId: 'x', botName: 'X' }] }, 'd')).statusCode).toBe(409);
});

test('撤回提问的请求时，回答的重新发送也随之撤回，不再按撤回的话去跑', async () => {
  const bot = await open();
  const a1 = app.tasks.send(bot.botId, '帮我准备周会议程', 'm-1');
  const asked = app.questions.ask(a1.taskId, {
    title: '确认', questions: [{ id: 'd', prompt: '哪天？', kind: 'choice', options: ['周一', '周三'] }],
  });
  app.tasks.patch(a1.taskId, { status: 'succeeded' });
  if (!('questionId' in asked)) throw new Error('no card');
  const { task: a2 } = app.questions.answer(asked.questionId, { answers: { d: '周一' }, expectedRevision: 1, requestId: 'ans-1' });
  await app.cancelTask(a2.taskId);
  const resent = await server.inject({
    method: 'POST', url: `/api/bots/${bot.botId}/messages`,
    payload: { content: '帮我准备周会议程', requestId: `resend:${a2.taskId}`, resendOf: a2.taskId },
  });
  const b = resent.json() as TaskRecord;
  const asking = app.tasks.chat(bot.botId).find(m => m.taskId === a1.taskId && m.role === 'user')!;
  await app.recallMessage(bot.botId, asking.id);
  expect(app.tasks.get(b.taskId).messageRecalledAt).toEqual(expect.any(String));
  expect(app.tasks.get(b.taskId).status).toBe('cancelled');
});

test('重新发送出的那条被撤回后，再点重新发送会说明原因，而不是悄悄重放撤回的那条', async () => {
  const bot = await open();
  const a = app.tasks.send(bot.botId, '整理', 'm-1');
  await app.cancelTask(a.taskId);
  const payload = { content: '整理', requestId: `resend:${a.taskId}`, resendOf: a.taskId };
  const first = (await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload })).json() as TaskRecord;
  const said = app.tasks.chat(bot.botId).find(m => m.taskId === first.taskId && m.role === 'user')!;
  await app.recallMessage(bot.botId, said.id);
  const again = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload });
  expect(again.statusCode).toBe(409);
  expect(again.json().error).toContain('编辑后重发');
});

test('查询一条请求是否已送达：只读缓存，没送达的不会因为查询而被发出', async () => {
  const bot = await open();
  const sent = app.tasks.send(bot.botId, '整理纪要', 'req-1');
  const found = await server.inject(`/api/bots/${bot.botId}/messages/requests/req-1`);
  expect(found.statusCode).toBe(200);
  expect(found.json().taskId).toBe(sent.taskId);
  const missing = await server.inject(`/api/bots/${bot.botId}/messages/requests/req-never`);
  expect(missing.statusCode).toBe(404);
  expect(app.tasks.list(bot.botId)).toHaveLength(1);
  const other = app.bots.create({ name: '别的助手', purpose: 'x' }, 'other').bot;
  expect((await server.inject(`/api/bots/${other.botId}/messages/requests/req-1`)).statusCode).toBe(404);
});

// Review 2026-10-25: the first send already turned its 记住 into a card; a second card would save the memory twice.
test('重新发送一条“记住…”消息不会再出一张记忆提议卡', async () => {
  const bot = await open();
  const stopped = app.tasks.send(bot.botId, '记住周会在周三', 'm-1');
  expect(app.proposals.listForTask(stopped.taskId).map(card => card.tool)).toEqual(['remember']);
  await app.cancelTask(stopped.taskId);

  const resent = await server.inject({
    method: 'POST', url: `/api/bots/${bot.botId}/messages`,
    payload: { content: '记住周会在周三', requestId: 'resend-1', resendOf: stopped.taskId },
  });
  expect(resent.statusCode).toBe(202);
  expect(app.proposals.listForTask(resent.json().taskId)).toEqual([]);
});
