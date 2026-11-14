import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
import { groupConversationId } from '../../src/contracts/group-chat.js';

const dir = realpathSync(resolve(process.argv[2]));
const inside = relative(realpathSync(tmpdir()), dir);
assert(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
const app = await openApplication({ dataDir: dir, delayMs: 60_000, testSimulation: true });
try {
  assert.equal(app.models.selection().mode, 'simulation');
  const main = app.bots.list().find(bot => bot.isMain)!;
  const meeting = app.bots.create({ name: '会议助手', purpose: '整理会议资料与行动项' }, 'parity-meeting').bot;
  const research = app.bots.create({ name: '研究助手', purpose: '核对事实和来源' }, 'parity-research').bot;
  const group = app.groups.create({
    name: '项目周会群', memberBotIds: [meeting.botId, research.botId], requestId: 'parity-group',
  });
  const prompt = '把四个项目的进展汇总成一页报告。先讲结论，再列行动项，没确认的地方保留待核。';
  const task = app.groups.send(group.groupId, { content: prompt, clientRequestId: 'parity-report' });
  const conversation = groupConversationId(group.groupId);
  // Separate introductory message matches the approved prototype; no model or simulated analysis is claimed.
  app.store.message(conversation, 'assistant', '整理好了。报告里分开列出了本期进展、下周安排和需要确认的事项。');
  const content = [
    '# 四项目汇报 · 本周例会', '',
    '## 执行总览', '',
    '四个项目本期完成了核心准备工作。内容整理与资料迁移继续推进；两项交付期限尚未确认，需要负责人补充。', '',
    '## 帮助中心', '', '核心流程说明已完成初稿。下一步补齐配图，并核对示例与真实操作是否一致。', '',
    '## 资料迁移', '', '已整理资料目录和版本清单；重复文件与缺失来源分别保留待核。', '',
    '## 通知体验', '', '已梳理需要用户决定的场景，接下来核对通知点击后的返回位置。', '',
    '## 移动端适配', '', '先保证阅读与回复顺畅，再验证附件、长表格和网络切换。实体设备验证尚未完成。', '',
    '## 风险与待核', '', '- 资料迁移的最终验收日期待核。', '- 移动端实体设备测试时间待核。', '',
    '## 下周行动', '', '| 事项 | 负责 | 期限 |', '| --- | --- | --- |',
    '| 核对帮助内容 | 林宁 | 周三 |', '| 补充资料来源 | 周岚 | 待核 |', '| 验证手机操作 | 陈一 | 待核 |', '',
    '来源：本原型合成资料。所有内容仅用于交互评选。',
  ].join('\n');
  const page = app.pages.publish(task.taskId, { instruction: prompt, title: '四项目汇报 · 本周例会', content });
  app.tasks.finish(task.taskId, 'succeeded', '你可以打开这份报告查看，也可以接着告诉我需要改哪里。');
  console.log(JSON.stringify({ main: main.botId, group: group.groupId, page: page.id, title: page.title }));
} finally {
  await app.close();
}
