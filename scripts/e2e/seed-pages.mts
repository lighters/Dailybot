import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';

const input = process.argv[2];
assert(input, 'seed-pages.mts 需要独立临时数据目录');
const dir = realpathSync(resolve(input));
const temporaryRoots = [realpathSync(tmpdir()), realpathSync('/tmp')];
assert(temporaryRoots.some(root => {
  const inside = relative(root, dir);
  return inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}), 'Page 种子只能写入系统临时目录的子目录');

const app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
// Production dispatcher timers are unref'ed; a standalone seed must keep Node alive while waitForTask observes them.
const keepAlive = setInterval(() => {}, 1000);
try {
  assert.equal(app.models.selection().mode, 'simulation', 'Page E2E 禁止真实模型');
  // seed.mts already adds one explicitly synthetic non-Faux call for its historical failure fixture.
  const priorLiveRows = app.metrics().liveRequests;
  const main = app.bots.list().find(bot => bot.isMain)!;
  const research = app.bots.create({ name: 'Page研究', purpose: '编写项目报告文档' }, 'pages-research').bot;
  const reviewer = app.bots.create({ name: 'Page核对', purpose: '核对报告中的待核事项' }, 'pages-reviewer').bot;
  const group = app.groups.create({
    name: 'Page验收组', memberBotIds: [research.botId, reviewer.botId], requestId: 'pages-group',
  });
  async function document(prompt: string, key: string) {
    const task = app.tasks.send(main.botId, prompt, key);
    await app.waitForTask(task.taskId);
    assert.equal(app.tasks.get(task.taskId).status, 'succeeded');
    const page = app.pages.read(`dlv:${task.taskId}`);
    assert.equal(page.simulated, true);
    assert(app.tasks.steps(task.taskId).some(step => step.toolName === 'publish_page'));
    return page.deliverable;
  }
  const first = await document('请生成一份项目报告文档，正文包含独立标记 PAGE_ALPHA。', 'pages-alpha');
  const second = await document('请生成一份会议报告文档，正文包含独立标记 PAGE_BETA。', 'pages-beta');
  const groupTask = app.groups.send(group.groupId, {
    content: '@Page研究 请生成一份项目报告文档，正文包含独立标记 PAGE_GROUP。',
    mentions: [research.botId], clientRequestId: 'pages-group-document',
  });
  await app.waitForTask(groupTask.taskId);
  assert.equal(app.tasks.get(groupTask.taskId).status, 'succeeded');
  const authorTask = app.tasks.children(groupTask.taskId).find(task => task.botId === research.botId);
  assert(authorTask, '真实群流程应创建作者子任务');
  const groupPage = app.pages.read(`dlv:${authorTask.taskId}`).deliverable;
  assert.equal(groupPage.groupId, group.groupId);
  assert.equal(groupPage.botId, research.botId);

  // Synchronous admission -> legitimate queued publication -> failed reply, before the dispatcher can claim this task.
  const failurePrompt = '请生成一份安全测试报告文档';
  const failureTask = app.tasks.send(main.botId, failurePrompt, 'pages-failed-reply');
  const unsafe = '<script>window.__PAGE_EXECUTED__ = true</script>\n' +
    '<img src=x onerror="window.__PAGE_EXECUTED__ = true">\n' +
    '[危险链接](javascript:window.__PAGE_EXECUTED__=true)';
  const content = [
    '# 安全与失败报告', '', 'PAGE_FAILED_REPLY · 合成验收，来源与日期待核。', '', unsafe, '',
    '| 项目 | 说明 |', '| --- | --- |', `| 长字段 | ${'长表格字段'.repeat(70)} |`, '',
    ...Array.from({ length: 60 }, (_, index) => `## 合成章节 ${index + 1}\n\n仅用于长文档滚动与焦点验收。`),
  ].join('\n');
  const failed = app.pages.publish(failureTask.taskId, { instruction: failurePrompt, title: '安全与失败报告', content });
  app.tasks.finish(failureTask.taskId, 'failed', undefined, '合成故障：文档已保存，最终聊天回复失败', {
    kind: 'network', code: 'ECONNRESET', stage: 'confirmation',
  });
  assert.equal(app.pages.read(failed.id).content, content);
  assert.equal(app.metrics().liveRequests, priorLiveRows, 'Page seed must not add real-model calls');
  console.log(JSON.stringify({
    main: main.botId, research: research.botId, reviewer: reviewer.botId,
    mainName: main.name, researchName: research.name, reviewerName: reviewer.name,
    groupId: group.groupId, groupName: group.name,
    pages: { first, second, group: groupPage, failed },
    tasks: { group: groupTask.taskId, failed: failureTask.taskId },
    evidence: {
      provider: 'Faux', addedLiveRequests: app.metrics().liveRequests - priorLiveRows,
      publication: 'real Pi publish_page except explicit failed-reply fixture',
    },
  }));
} finally {
  clearInterval(keepAlive);
  await app.close();
}
