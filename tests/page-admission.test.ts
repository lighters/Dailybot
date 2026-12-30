import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { PageService } from '../src/tasks/pages.js';
import { TaskService } from '../src/tasks/service.js';
import { groupConversationId } from '../src/contracts/group-chat.js';

let dir: string;
let app: Application;
let pages: PageService;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-page-admission-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  pages = new PageService(app.store);
  app.tasks.setPageService(pages);
});
afterEach(async () => {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});
function source() {
  const bot = app.bots.create({ name: '作者', purpose: '写报告' }, 'author').bot;
  const task = app.tasks.send(bot.botId, '写一份项目报告', 'source');
  const page = pages.publish(task.taskId, { instruction: '写一份项目报告', title: '原稿', content: '原始正文' });
  app.tasks.finish(task.taskId, 'succeeded', '文档已保存');
  return { bot, task, page, input: { id: page.id, version: page.version } };
}

test('read admission freezes body without revision authority and Faux completion preserves the source', async () => {
  const { bot, page, input } = source();
  const task = app.tasks.send(bot.botId, '总结这份报告', 'read', { pageReference: input });
  expect(task.pageReference).toMatchObject({ ...input, content: '原始正文', action: 'read' });
  expect(task.revisionOf).toBeUndefined();
  expect(() => pages.publish(task.taskId, {
    instruction: '总结这份报告', title: '伪修改', content: '不能写入',
  })).toThrow();
  await app.waitForTask(task.taskId, 15_000);
  expect(pages.read(page.id).content).toBe('原始正文');
  expect(pages.read(page.id).versions).toHaveLength(1);
  expect(() => app.tasks.send(bot.botId, '总结这份报告', 'read', {
    pageReference: { ...input, version: 2 },
  })).toThrow('冲突');
});

test('resend and question reruns reuse the original reference even after the original page becomes unavailable', () => {
  const { bot, page, input } = source();
  const task = app.tasks.send(bot.botId, '修改文档标题', 'revision', { pageReference: input });
  app.tasks.finish(task.taskId, 'failed', undefined, '模型失败');
  app.store.put('deliverable', page.id, { ...page, excluded: true });
  const resent = app.tasks.send(bot.botId, task.prompt, 'resend', { resendOf: task.taskId });
  expect(resent.pageReference).toEqual(task.pageReference);
  const answer = app.tasks.send(bot.botId, task.prompt, 'answer', { rerunOf: task });
  expect(answer.pageReference).toEqual(task.pageReference);
  expect(() => app.tasks.send(bot.botId, task.prompt, 'mixed', {
    resendOf: task.taskId, pageReference: input,
  })).toThrow('不能另带');
});

test('answering a real question card preserves its original frozen Page instead of reading the changed source', async () => {
  const { bot, page, input } = source();
  const task = app.tasks.send(bot.botId, '总结报告', 'asking', { pageReference: input });
  const asked = app.questions.ask(task.taskId, {
    title: '确认重点', questions: [{ id: 'focus', prompt: '重点是什么', kind: 'text' }],
  });
  expect('questionId' in asked).toBe(true);
  if (!('questionId' in asked)) throw new Error('expected question');
  app.tasks.finish(task.taskId, 'succeeded', '请确认重点');
  app.store.put('deliverable', page.id, { ...page, excluded: true });
  const result = app.questions.answer(asked.questionId, {
    answers: { focus: '进展' }, expectedRevision: 1, requestId: 'answered',
  });
  expect(result.task.pageReference).toEqual(task.pageReference);
  await app.waitForTask(result.task.taskId, 15_000);
});

test('simulation retry inherits the frozen Page even when its source is removed, with no renewed authority', () => {
  const { bot, page, input } = source();
  const read = app.tasks.send(bot.botId, '总结报告', 'sim-read', { pageReference: input });
  app.tasks.finish(read.taskId, 'succeeded', '模拟总结');
  app.store.put('deliverable', page.id, { ...page, excluded: true });
  const liveTasks = new TaskService(app.store, app.bots, 12, 1, () => ({
    mode: 'chatgpt', providerId: 'fixture', modelId: 'fixture-1',
  }));
  const retry = liveTasks.retrySimulation(read.taskId, 'sim-retry');
  expect(retry.pageReference).toEqual(read.pageReference);
  expect(() => pages.publish(retry.taskId, {
    instruction: '总结报告', title: '错误写入', content: '不能写入',
  })).toThrow();
});

test('recalled Page blocks resend, question rerun and simulation retry even with a stale in-memory reference', () => {
  const { bot, task: original, input } = source();
  const reader = app.tasks.send(bot.botId, '总结报告', 'reader', { pageReference: input });
  app.tasks.finish(reader.taskId, 'failed', undefined, '合成失败');
  const simulated = app.tasks.send(bot.botId, '总结报告', 'simulated', { pageReference: input });
  app.tasks.finish(simulated.taskId, 'succeeded', '合成总结');
  const messageId = app.store.taskMessageIds(original.taskId, 'user')[0];
  app.tasks.recall(bot.botId, messageId);
  expect(() => app.tasks.send(bot.botId, reader.prompt, 'resend-recalled', { resendOf: reader.taskId })).toThrow();
  expect(() => app.tasks.send(bot.botId, reader.prompt, 'answer-recalled', { rerunOf: reader })).toThrow();
  const liveTasks = new TaskService(app.store, app.bots, 12, 1, () => ({
    mode: 'chatgpt', providerId: 'fixture', modelId: 'fixture-1',
  }));
  expect(() => liveTasks.retrySimulation(simulated.taskId, 'retry-recalled')).toThrow();
});

test.each(['隐藏风险章节', '把风险那一节去掉', '请修改文档，不要改变其他内容'])(
  'natural edit %s freezes revise and publishes exactly one new version', async prompt => {
    const { bot, page, input } = source();
    const task = app.tasks.send(bot.botId, prompt, 'natural-revise', { pageReference: input });
    expect(task.pageReference?.action).toBe('revise');
    await app.waitForTask(task.taskId, 15_000);
    const published = app.deliverables.forTask(task.taskId);
    expect(published).toMatchObject({ rootId: page.rootId, version: 2, previousId: page.id });
    expect(pages.read(page.id).content).toBe('原始正文');
  },
);

test('confirmed prototype creation request produces an explicit Page using Faux, not merely a long reply', async () => {
  const bot = app.bots.create({ name: '作者', purpose: '写报告' }, 'natural-author').bot;
  const prompt = '把四个项目的进展汇总成一页报告。先讲结论，再列行动项，没确认的地方保留待核。';
  const task = app.tasks.send(bot.botId, prompt, 'natural-create');
  await app.waitForTask(task.taskId, 15_000);
  expect(app.deliverables.forTask(task.taskId)?.page?.simulated).toBe(true);
});

test('cancelled reply keeps the committed Page artifact and refuses to resend its operation', () => {
  const bot = app.bots.create({ name: '作者', purpose: '报告' }, 'author').bot;
  const task = app.tasks.send(bot.botId, '写一份项目报告', 'cancelled-write');
  const page = pages.publish(task.taskId, { instruction: task.prompt, title: '已存稿', content: '已存正文' });
  app.tasks.requestCancel(task.taskId);
  app.tasks.settleCancel(task.taskId);
  expect(app.tasks.get(task.taskId)).toMatchObject({ phase: '文档已保存 · 回复已取消', replyStatus: 'failed' });
  expect(pages.read(page.id).content).toBe('已存正文');
  expect(() => app.tasks.send(bot.botId, task.prompt, 'resend-cancelled', { resendOf: task.taskId })).toThrow('已经保存');
});

test('two admitted revisions conflict without overwriting the source or the committed newest version', () => {
  const { bot, page, input } = source();
  const first = app.tasks.send(bot.botId, '修改文档标题', 'first', { pageReference: input });
  const second = app.tasks.send(bot.botId, '修改文档标题', 'second', { pageReference: input });
  const args = { instruction: '修改文档标题', title: '新版', content: '新正文' };
  const revised = pages.publish(first.taskId, args);
  expect(() => pages.publish(second.taskId, args)).toThrow('版本');
  app.tasks.finish(first.taskId, 'succeeded', '# 普通确认\n不能替换正文');
  expect(pages.read(revised.id).content).toBe('新正文');
  expect(pages.read(page.id).content).toBe('原始正文');
});

test('saved Page reply failure cannot resend an operation and reply retry only confirms the saved receipt', async () => {
  const bot = app.bots.create({ name: '作者', purpose: '写报告' }, 'author').bot;
  const task = app.tasks.send(bot.botId, '写一份项目报告', 'write');
  const page = pages.publish(task.taskId, { instruction: '写一份项目报告', title: '报告', content: '已存正文' });
  app.tasks.finish(task.taskId, 'failed', undefined, '回复失败');
  expect(() => app.tasks.send(bot.botId, task.prompt, 'duplicate', { resendOf: task.taskId })).toThrow('已经保存');
  const retry = app.tasks.retryReply(task.taskId, 'reply');
  expect(retry).toMatchObject({ origin: 'reply', replyRetryOf: task.taskId });
  await app.waitForTask(retry.taskId, 15_000);
  expect(pages.read(page.id).content).toBe('已存正文');
  expect(app.deliverables.forTask(retry.taskId)).toBeUndefined();
  expect(app.tasks.get(task.taskId).replyStatus).toBe('succeeded');
});

test('group reference enforces scope and author mention without reordering; non-author children are read-only', async () => {
  const author = app.bots.create({ name: '作者', purpose: '写报告' }, 'author').bot;
  const reviewer = app.bots.create({ name: '审阅', purpose: '核对报告' }, 'reviewer').bot;
  const group = app.groups.create({ memberBotIds: [author.botId, reviewer.botId], requestId: 'group' });
  const original = app.groups.send(group.groupId, {
    content: '写一份项目报告', mentions: [author.botId], clientRequestId: 'original',
  });
  const child = app.handoffs.admit(original.taskId, { botId: author.botId, objective: original.prompt });
  const page = pages.publish(child.taskId, { instruction: original.prompt, title: '群报告', content: '群正文' });
  app.tasks.finish(child.taskId, 'succeeded', '已写好');
  app.tasks.finish(original.taskId, 'succeeded', '已完成');
  const pageReference = { id: page.id, version: 1 };
  expect(() => app.groups.send(group.groupId, {
    content: '修改文档标题', mentions: [reviewer.botId], clientRequestId: 'missing-author', pageReference,
  })).toThrow('@ 原作者');
  expect(() => app.tasks.send(author.botId, '阅读文档', 'wrong-scope', { pageReference })).toThrow();
  const read = app.groups.send(group.groupId, { content: '总结文档', clientRequestId: 'read', pageReference });
  expect(read.groupReworks).toBeUndefined();
  expect(read.pageReference?.action).toBe('read');
  await app.waitForTask(read.taskId, 15_000);
  const revised = app.groups.send(group.groupId, {
    content: '修改文档标题', mentions: [reviewer.botId, author.botId], clientRequestId: 'revise', pageReference,
  });
  expect(revised.groupMentions).toEqual([reviewer.botId, author.botId]);
  expect(pages.canOfferPublication(revised)).toBe(false);
  const review = app.handoffs.admit(revised.taskId, { botId: reviewer.botId, objective: revised.prompt });
  expect(pages.canOfferPublication(review)).toBe(false);
  expect(review.pageReference).toEqual({ ...revised.pageReference, action: 'read' });
  app.tasks.finish(review.taskId, 'succeeded', '核对完成');
  const writing = app.handoffs.admit(revised.taskId, { botId: author.botId, objective: revised.prompt });
  expect(writing.pageReference).toEqual(revised.pageReference);
  expect(pages.canOfferPublication(writing)).toBe(true);
  expect(pages.canOfferPublication({ ...writing, pageReference: { ...writing.pageReference!, groupId: 'other' } })).toBe(false);
  const newest = pages.publish(writing.taskId, { instruction: revised.prompt, title: '新版', content: '群新版' });
  expect(newest.version).toBe(2);
  expect(pages.canOfferPublication(writing)).toBe(false);
  app.tasks.finish(writing.taskId, 'failed', undefined, '回复失败');
  const retry = app.tasks.retryReply(writing.taskId, 'group-reply');
  expect(retry.groupId).toBe(group.groupId);
  await app.waitForTask(retry.taskId, 15_000);
  expect(app.store.chat(author.botId)).toEqual([]);
  expect(app.store.chat(groupConversationId(group.groupId)).some(message => message.taskId === retry.taskId)).toBe(true);
  expect(pages.read(newest.id).content).toBe('群新版');
});
