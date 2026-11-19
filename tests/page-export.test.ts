import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { chatArtifact, deliverableDownload } from '../src/artifacts/chat-artifact.js';
import { deliverableId, type Deliverable } from '../src/contracts/deliverable.js';
import { withDigest } from '../src/contracts/digest.js';
import { PageService } from '../src/tasks/pages.js';

const fixtures: { app: Application; dir: string }[] = [];
afterEach(async () => {
  for (const { app, dir } of fixtures.splice(0)) {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-page-export-'));
  const app = await openApplication({ dataDir: join(dir, 'app'), delayMs: 60_000, testSimulation: true });
  fixtures.push({ app, dir });
  const bot = app.bots.create({ name: '作者', purpose: '文档' }, 'author').bot;
  const task = app.tasks.send(bot.botId, '请写一份报告', 'report');
  const page: Deliverable = {
    id: deliverableId(task.taskId), rootId: deliverableId(task.taskId), taskId: task.taskId,
    botId: bot.botId, title: '独立正文标题', version: 2, createdAt: task.createdAt,
    page: { content: '# 独立正文\n\n这是完整文档。', simulated: false },
  };
  app.store.put('deliverable', page.id, page);
  return { app, bot, task, page, pages: new PageService(app.store) };
}

test('Page exports and Library use the immutable body, not the short final explanation or digest', async () => {
  const { app, bot, task, page } = await setup();
  app.tasks.patch(task.taskId, { digest: [{
    title: '回复独有动态', topic: '动态', body: '不属于文档', why: '参考',
    source: { url: 'https://example.com', firsthand: false, verified: false },
  }] });
  app.tasks.finish(task.taskId, 'succeeded', '文档已写好。');
  const final = app.tasks.get(task.taskId);
  const download = deliverableDownload(final, page.version, page);
  expect(download.fileName).toContain('独立正文标题-第2版');
  expect(download.content).toBe(`> 第 2 版\n\n${page.page!.content}\n`);
  expect(chatArtifact(final, page).content).toContain(page.page!.content);
  expect(chatArtifact(final, page).content).not.toContain('文档已写好。');
  expect(chatArtifact(final, page).content).not.toContain('回复独有动态');
  const saved = app.library.saveResult(bot.botId, task.taskId);
  expect(saved.note.content).toBe(page.page!.content);
  expect(app.library.saveResult(bot.botId, task.taskId)).toEqual({ note: saved.note, created: false });
  expect(saved.note.id).toBe(`result:${task.taskId}`);
});

test('a persisted Page remains readable, downloadable and saveable when the final reply failed', async () => {
  const { app, bot, task, page, pages } = await setup();
  app.tasks.finish(task.taskId, 'failed', undefined, '回复失败');
  const final = app.tasks.get(task.taskId);
  expect(pages.read(page.id).content).toBe(page.page!.content);
  expect(deliverableDownload(final, page.version, page).content).toContain(page.page!.content);
  expect(chatArtifact(final, page).content).toContain('## 已保存文档');
  expect(app.library.saveResult(bot.botId, task.taskId).note.content).toBe(page.page!.content);
});

test('Page simulation is frozen independently of reply model and reply truncation is not a Page truncation', async () => {
  const { app, bot, task, page } = await setup();
  app.tasks.finish(task.taskId, 'succeeded', '被截断的解释');
  app.tasks.patch(task.taskId, { responseTruncated: true });
  const final = app.tasks.get(task.taskId);
  const complete = deliverableDownload(final, page.version, page).content;
  expect(complete).not.toContain('模拟成果');
  expect(complete).not.toContain('截断');
  const simulated = { ...page, page: { ...page.page!, simulated: true } };
  app.store.put('deliverable', page.id, simulated);
  expect(deliverableDownload(final, page.version, simulated).content).toContain('模拟成果，不是真实模型生成');
  expect(chatArtifact(final, simulated).content).toContain('模拟成果，不是真实模型生成');
  expect(app.library.saveResult(bot.botId, task.taskId).note.content).toContain('模拟 Provider：未进行真实专业分析');
});

test('legacy exports and Library retain withDigest and mark incomplete legacy output honestly', async () => {
  const { app, bot, task } = await setup();
  app.store.remove('deliverable', deliverableId(task.taskId));
  app.tasks.finish(task.taskId, 'succeeded', '# 旧报告\n正文');
  app.tasks.patch(task.taskId, { responseTruncated: true, digest: [{
    title: '保留动态', topic: '动态', body: '旧正文补充', why: '相关',
    source: { url: 'https://example.com/legacy', firsthand: false, verified: false },
  }] });
  const final = app.tasks.get(task.taskId);
  const legacy = app.deliverables.setSaved(final, true);
  const expected = withDigest(final.response!, final.digest);
  expect(deliverableDownload(final, 1, legacy).content).toContain(expected);
  expect(deliverableDownload(final, 1, legacy).content).toContain('截断');
  expect(chatArtifact(final, legacy).content).toContain(expected);
  expect(app.library.saveResult(bot.botId, task.taskId).note.content).toBe(expected);
});

test.each(['chatgpt', 'simulation', undefined] as const)(
  'saved legacy reply uses only its own frozen model evidence (%s) and the reply truncation',
  async mode => {
    const { app, pages, page, task } = await setup();
    const legacy = { ...page, page: undefined, excluded: false };
    app.store.put('deliverable', page.id, legacy);
    app.tasks.finish(task.taskId, 'succeeded', '旧记录正文');
    app.tasks.patch(task.taskId, {
      model: mode ? { mode, providerId: 'fixture', modelId: 'fixture' } : undefined,
      modelRoute: undefined, modelUsage: undefined, responseTruncated: true,
    });
    const detail = pages.read(page.id);
    expect(detail.simulated).toBe(mode ? mode === 'simulation' : null);
    expect(detail.truncated).toBe(true);
    const markdown = deliverableDownload(app.tasks.get(task.taskId), legacy.version, legacy).content;
    expect(markdown).toContain('第 2 版');
    expect(markdown.includes('生成方式未记录')).toBe(mode === undefined);
    expect(markdown.includes('模拟成果')).toBe(mode === 'simulation');
    expect(markdown).toContain('内容已截断，文档不完整');
    expect(markdown).toContain(detail.content);
  },
);

test.each(['group', 'recalled', 'archived'] as const)('%s Page cannot be saved into a private Library', async state => {
  const { app, bot, task, page } = await setup();
  app.tasks.finish(task.taskId, 'failed');
  if (state === 'group') {
    app.tasks.patch(task.taskId, { groupId: 'group' });
    app.store.put('deliverable', page.id, { ...page, groupId: 'group' });
  }
  if (state === 'recalled') app.tasks.patch(task.taskId, { messageRecalledAt: new Date().toISOString() });
  if (state === 'archived') app.store.put('bot', bot.botId, { ...bot, status: 'archived' });
  expect(() => app.library.saveResult(bot.botId, task.taskId)).toThrow();
  expect(app.store.get('bot-library', `result:${task.taskId}`)).toBeUndefined();
  if (state === 'recalled') {
    const final = app.tasks.get(task.taskId);
    expect(() => deliverableDownload(final, page.version, page)).toThrow();
    expect(() => chatArtifact(final, page)).toThrow();
  }
});

test('artifact snapshot truncation reports the persisted prefix length, not a hard-coded limit', async () => {
  const { app, task, page } = await setup();
  app.tasks.patch(task.taskId, { libraryContext: [{
    id: 'material', title: '长文前缀', content: '已收到的前缀', revision: 3, truncated: true,
  }] });
  app.tasks.finish(task.taskId, 'failed');
  const artifact = chatArtifact(app.tasks.get(task.taskId), page).content;
  expect(artifact).toContain('此任务只接收了开头 6 字符');
  expect(artifact).not.toContain('前2000字符');
});

test('legacy unfinished tasks without a Page still refuse downloads and saving', async () => {
  const { app, bot, task, page } = await setup();
  app.store.put('deliverable', page.id, { ...page, page: undefined });
  app.tasks.finish(task.taskId, 'failed');
  const final = app.tasks.get(task.taskId);
  expect(() => deliverableDownload(final, 1)).toThrow('尚无已保存的完整结果');
  expect(() => chatArtifact(final)).toThrow('尚无已保存的完整结果');
  expect(() => app.library.saveResult(bot.botId, task.taskId)).toThrow();
});

test('a selected Page with no generation evidence preserves unknown in the work record', async () => {
  const { task, page } = await setup();
  const old = { ...page, page: { content: '旧文档' }, truncated: true as const };
  const output = chatArtifact({ ...task, model: undefined, modelRoute: undefined, modelUsage: undefined }, old).content;
  expect(output).toContain('生成方式未记录');
  expect(output).toContain('内容已截断，文档不完整');
  expect(output).not.toMatch(/非模拟|模拟 Provider/);
});
