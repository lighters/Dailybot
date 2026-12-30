import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { deliverableDownload } from '../src/artifacts/chat-artifact.js';
import type { Deliverable } from '../src/contracts/deliverable.js';
import type { ChatMessage } from '../src/contracts/domain.js';

let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-page-delegation-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

function delegatedPage() {
  const parentBot = app.bots.list().find(bot => bot.isMain)!;
  const author = app.bots.create({ name: '作者', purpose: '撰写文档' }, 'author').bot;
  const objective = '写一份项目报告';
  const parent = app.tasks.send(parentBot.botId, `让「作者」负责：${objective}`, 'create');
  const child = app.handoffs.admit(parent.taskId, { botId: author.botId, objective });
  const page = app.pages.publish(child.taskId, { instruction: objective, title: '项目报告', content: '# 原稿\n\n进展正常。' });
  return { parentBot, author, parent, child, page };
}

test('a subtask cannot turn an ordinary request for notes into a Page request', () => {
  const lead = app.bots.list().find(bot => bot.isMain)!;
  const author = app.bots.create({ name: '会议助手', purpose: '整理纪要' }, 'minute-taker').bot;
  const parent = app.tasks.send(lead.botId, '让会议助手整理纪要', 'simple');
  const child = app.handoffs.admit(parent.taskId, { botId: author.botId, objective: '整理纪要' });
  expect(app.pages.canOfferPublication(child)).toBe(false);
  expect(app.pages.canOfferPublication({ ...child, prompt: '写一份项目报告' })).toBe(false);
});

test('Faux runtime delegates document creation through Handoff and publishes the child Page', async () => {
  const parentBot = app.bots.list().find(bot => bot.isMain)!;
  const author = app.bots.create({ name: '作者', purpose: '撰写文档' }, 'runtime-author').bot;
  const parent = app.tasks.send(parentBot.botId, '让「作者」负责：写一份项目报告', 'runtime-create');
  await app.waitForTask(parent.taskId);
  expect(app.tasks.get(parent.taskId).status).toBe('succeeded');
  const children = app.tasks.children(parent.taskId);
  expect(children).toHaveLength(1);
  expect(children[0]).toMatchObject({ botId: author.botId, status: 'succeeded', origin: 'delegation' });
  const published = app.pages.read(`dlv:${children[0].taskId}`);
  expect(published.deliverable).toMatchObject({ botId: author.botId, version: 1 });
  expect(published.simulated).toBe(true);
  expect(app.tasks.steps(children[0].taskId).some(step => step.toolName === 'publish_page')).toBe(true);
});

test.each(['failed', 'cancelled'] as const)(
  'delegated Page survives %s final reply and receipt retry appears only in the parent chat', async status => {
    const { parentBot, author, parent, child, page } = delegatedPage();
    if (status === 'cancelled') {
      app.tasks.requestCancel(child.taskId);
      app.tasks.settleCancel(child.taskId);
    } else {
      app.tasks.finish(child.taskId, 'failed', undefined, '合成最终回复失败');
    }
    app.tasks.finish(parent.taskId, 'succeeded', '文档已保存');
    const retry = app.tasks.retryReply(child.taskId, 'retry');
    expect(retry).toMatchObject({ botId: parentBot.botId, origin: 'reply', replyRetryOf: child.taskId });
    expect(retry.pageReference).toBeUndefined();
    expect(() => app.pages.publish(retry.taskId, {
      instruction: retry.prompt, title: '不能发布', content: '不能写入',
    })).toThrow('没有授权');
    expect(() => app.handoffs.admit(retry.taskId, {
      botId: author.botId, objective: '写一份新报告',
    })).toThrow('只有用户当前聊天任务');
    await app.waitForTask(retry.taskId);
    expect(app.tasks.get(retry.taskId).status).toBe('succeeded');
    const receiptMessages = app.tasks.chat(parentBot.botId).filter(message => message.taskId === retry.taskId);
    expect(receiptMessages.map(message => message.role)).toEqual(['system', 'assistant']);
    expect(app.tasks.chat(author.botId).filter(message => message.taskId === retry.taskId)).toEqual([]);
    expect(app.pages.read(page.id).content).toBe(page.page!.content);
    expect(app.pages.read(page.id).versions).toHaveLength(1);
    expect(app.tasks.children(parent.taskId)).toHaveLength(1);
    server = await createHttpServer(app);
    const parentResponse = await server.inject(`/api/bots/${parentBot.botId}/chat`);
    const authorResponse = await server.inject(`/api/bots/${author.botId}/chat`);
    expect(parentResponse.statusCode).toBe(200);
    expect(authorResponse.statusCode).toBe(200);
    const parentChat = parentResponse.json<{ pages: Deliverable[]; messages: ChatMessage[] }>();
    const authorChat = authorResponse.json<{ pages: Deliverable[]; messages: ChatMessage[] }>();
    expect(parentChat.pages.map(item => item.id)).toContain(page.id);
    expect(authorChat.pages.map(item => item.id)).not.toContain(page.id);
    expect(authorChat.messages.some(message => message.taskId === retry.taskId)).toBe(false);
  }
);

test('explicit named author revision creates v2 in the original child Page lineage', () => {
  const { parentBot, author, parent, child, page } = delegatedPage();
  app.tasks.finish(child.taskId, 'succeeded', '原稿已保存');
  app.tasks.finish(parent.taskId, 'succeeded', '已完成');
  const objective = '修改这份文档，补充风险清单';
  const revision = app.tasks.send(parentBot.botId, `让「作者」负责：${objective}`, 'revise', {
    pageReference: { id: page.id, version: page.version },
  });
  expect(revision.pageReference?.action).toBe('revise');
  const nextChild = app.handoffs.admit(revision.taskId, { botId: author.botId, objective });
  const next = app.pages.publish(nextChild.taskId, { instruction: objective, title: page.title, content: '新版风险待核。' });
  expect(next).toMatchObject({ rootId: page.id, previousId: page.id, version: 2, botId: author.botId });
  expect(app.pages.read(page.id).content).toBe(page.page!.content);
});

test('parent read preserves the Page and named author revision creates v2 while another child stays read-only', () => {
  const { parentBot, author, parent, child, page } = delegatedPage();
  app.tasks.finish(child.taskId, 'succeeded', '原稿已保存');
  app.tasks.finish(parent.taskId, 'succeeded', '已完成');
  const reference = { id: page.id, version: page.version };
  const read = app.tasks.send(parentBot.botId, '阅读这份文档并说明重点', 'read', { pageReference: reference });
  expect(read.pageReference?.action).toBe('read');
  expect(() => app.pages.publish(read.taskId, {
    instruction: read.prompt, title: '越权修改', content: '不能覆盖',
  })).toThrow('没有授权');
  app.tasks.finish(read.taskId, 'succeeded', '进展正常');
  const reviewer = app.bots.create({ name: '审阅者', purpose: '审阅文档' }, 'reviewer').bot;
  const objective = '修改这份文档，补充风险清单';
  const reviewObjective = '阅读这份文档并检查风险';
  const revision = app.tasks.send(parentBot.botId,
    `让「作者」负责：${objective}；让「审阅者」负责：${reviewObjective}`, 'revise', { pageReference: reference });
  expect(revision.pageReference?.action).toBe('revise');
  const authorChild = app.handoffs.admit(revision.taskId, { botId: author.botId, objective });
  expect(authorChild.pageReference?.action).toBe('revise');
  expect(() => app.pages.publish(authorChild.taskId, {
    instruction: revision.prompt, title: page.title, content: '不能用整条父指令授权',
  })).toThrow('必须摘自当前用户消息');
  expect(() => app.pages.publish(authorChild.taskId, {
    instruction: reviewObjective, title: page.title, content: '不能用其他目标授权',
  })).toThrow('必须摘自当前用户消息');
  const next = app.pages.publish(authorChild.taskId, {
    instruction: objective, title: '项目报告', content: '# 新稿\n\n进展正常。\n\n风险待核。',
  });
  expect(next).toMatchObject({ rootId: page.rootId, previousId: page.id, version: 2, botId: author.botId });
  app.tasks.finish(authorChild.taskId, 'succeeded', '新版已保存');
  const otherChild = app.handoffs.admit(revision.taskId, { botId: reviewer.botId, objective: reviewObjective });
  expect(otherChild.pageReference?.action).toBe('read');
  expect(() => app.pages.publish(otherChild.taskId, {
    instruction: reviewObjective, title: '无权新版', content: '不能写入',
  })).toThrow('没有授权');
  expect(app.pages.read(page.id).content).toBe(page.page!.content);
  expect(app.pages.read(page.id).versions.map(item => item.version)).toEqual([1, 2]);
});

test('a generic parent revision cannot write for the original author or expand the Page conversation scope', () => {
  const { parentBot, author, parent, child, page } = delegatedPage();
  app.tasks.finish(child.taskId, 'succeeded', '原稿已保存');
  app.tasks.finish(parent.taskId, 'succeeded', '已完成');
  const pageReference = { id: page.id, version: page.version };
  const revision = app.tasks.send(parentBot.botId, '修改这份文档，补充风险清单', 'generic-revise', { pageReference });
  expect(revision.pageReference?.action).toBe('read');
  expect(() => app.pages.publish(revision.taskId, {
    instruction: revision.prompt, title: page.title, content: '父助手不能代写',
  })).toThrow('没有授权');
  expect(() => app.handoffs.admit(revision.taskId, {
    botId: author.botId, objective: revision.prompt,
  })).toThrow('未明确授权');
  expect(() => app.tasks.send(author.botId, '修改这份文档', 'author-private', { pageReference })).toThrow();
  const other = app.bots.create({ name: '其他助手', purpose: '整理文档' }, 'other-conversation').bot;
  expect(() => app.tasks.send(other.botId, '阅读文档', 'other-private', { pageReference })).toThrow();
  expect(app.pages.read(page.id).versions).toHaveLength(1);
});

test('another named target revision does not promote the original author read objective', () => {
  const { parentBot, author, parent, child, page } = delegatedPage();
  app.tasks.finish(child.taskId, 'succeeded', '原稿已保存');
  app.tasks.finish(parent.taskId, 'succeeded', '已完成');
  const reviewer = app.bots.create({ name: '审阅者', purpose: '审阅文档' }, 'reviewer').bot;
  const objective = '阅读这份文档并检查风险';
  const revision = app.tasks.send(parentBot.botId,
    `让「作者」负责：${objective}；让「审阅者」负责：修改这份文档`, 'wrong-target', {
      pageReference: { id: page.id, version: page.version },
    });
  expect(revision.pageReference?.action).toBe('read');
  const reading = app.handoffs.admit(revision.taskId, {
    botId: author.botId, objective: '修改这份文档',
  });
  expect(reading.prompt).toBe(objective);
  expect(reading.pageReference?.action).toBe('read');
  expect(() => app.pages.publish(reading.taskId, {
    instruction: objective, title: page.title, content: '不能提升为修订',
  })).toThrow('没有授权');
  app.tasks.finish(reading.taskId, 'succeeded', '已阅读');
  const reviewing = app.handoffs.admit(revision.taskId, { botId: reviewer.botId, objective: '修改这份文档' });
  expect(reviewing.pageReference?.action).toBe('read');
  expect(() => app.pages.publish(reviewing.taskId, {
    instruction: reviewing.prompt, title: page.title, content: '不能跨作者写入',
  })).toThrow('没有授权');
});

test.each([
  '让「作者」负责：阅读这份文档。材料：修改这份文档，补充风险清单',
  '让「作者」负责：修改这份文档；让「不存在的助手」负责：阅读文档',
  '解释让「作者」负责：修改这份文档',
  '不要让「作者」负责：修改这份文档',
])('full trusted prompt refuses reference promotion for %s', prompt => {
  const { parentBot, parent, child, page } = delegatedPage();
  app.tasks.finish(child.taskId, 'succeeded', '原稿已保存');
  app.tasks.finish(parent.taskId, 'succeeded', '已完成');
  const task = app.tasks.send(parentBot.botId, prompt, 'untrusted-revise', {
    pageReference: { id: page.id, version: page.version },
  });
  expect(task.pageReference?.action).toBe('read');
  expect(() => app.pages.publish(task.taskId, {
    instruction: prompt, title: page.title, content: '不能写入',
  })).toThrow('没有授权');
  expect(app.pages.read(page.id).versions).toHaveLength(1);
});

test('delegated non-group Page refuses private Library and source plans without changing result management', () => {
  const { parentBot, author, parent, child, page } = delegatedPage();
  app.tasks.finish(child.taskId, 'succeeded', '已保存');
  app.tasks.finish(parent.taskId, 'succeeded', '已完成');
  expect(() => app.library.saveResult(author.botId, child.taskId)).toThrow('交办文档');
  expect(() => app.library.saveResult(parentBot.botId, child.taskId)).toThrow('成果不存在');
  const source = { taskId: child.taskId, title: page.title, materials: 'snapshot' as const };
  expect(() => app.workspace.createRoutine(author.botId, {
    requestId: 'private-plan', name: '每次写报告', prompt: '参考原稿', intervalMinutes: 60, source,
  })).toThrow('交办文档');
  expect(app.workspace.details(author.botId).library).toEqual([]);
  expect(app.workspace.details(author.botId).routines).toEqual([]);
  const ordinaryPlan = app.workspace.createRoutine(author.botId, {
    requestId: 'ordinary-plan', name: '普通计划', prompt: '整理工作', intervalMinutes: 60,
  });
  expect(() => app.workspace.updateRoutine(author.botId, ordinaryPlan.id, { source }, ordinaryPlan.revision))
    .toThrow('交办文档');
  expect(app.workspace.details(author.botId).routines[0].source).toBeUndefined();
  expect(app.workspace.details(parentBot.botId).library).toEqual([]);
  expect(app.workspace.details(parentBot.botId).routines).toEqual([]);
  const saved = app.deliverables.setSaved(app.tasks.get(child.taskId), true);
  expect(saved.id).toBe(page.id);
  expect(saved.botId).toBe(author.botId);
  expect(deliverableDownload(app.tasks.get(child.taskId), page.version, saved).content).toContain(page.page!.content);
  const excluded = app.deliverables.setSaved(app.tasks.get(child.taskId), false);
  expect(excluded).toMatchObject({ id: page.id, botId: author.botId, excluded: true, page: page.page });
  const restored = app.deliverables.setSaved(app.tasks.get(child.taskId), true);
  expect(restored).toMatchObject({ id: page.id, botId: author.botId, excluded: false, page: page.page });
  expect(app.pages.read(page.id).content).toBe(page.page!.content);
});
