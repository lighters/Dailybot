import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ProductStore } from '../../src/storage/product-store.js';
import { BotService } from '../../src/bots/service.js';
import { TaskService } from '../../src/tasks/service.js';
import { WorkspaceService } from '../../src/bots/workspace.js';

// R7-02 direction C (branch): a plan run's reply in 研究助手's chat with a published 动态 card of two synthetic items. Argument:
// a temporary data directory; run seed.mts first.
const dir = process.argv[2];
if (!dir || resolve(dir).startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('seed-digest.mts 只能写入临时目录，不能写入 ~/Library/Application Support/Dailybot 下的任何目录');
  process.exit(2);
}
const store = new ProductStore(join(dir, 'product.sqlite'));
const bots = new BotService(store);
const tasks = new TaskService(store, bots, 12, 0, () => ({ mode: 'simulation', providerId: 'faux', modelId: 'faux-1' }));
const research = bots.list().find(b => b.name === '研究助手')!;
const workspace = new WorkspaceService(store, tasks, bots);
const schedule = { kind: 'calendar' as const, timeZone: 'Asia/Shanghai' as const, weekdays: [1, 2, 3, 4, 5], times: ['08:00'] };
const plan = workspace.createRoutine(research.botId, {
  name: '每天 AI 动态（合成）', prompt: '整理 AI 编程助手的动态', schedule, requestId: 'digest-plan',
});
// The plan's instructions as last set on 10/24 (Shanghai), so the card says 按 10/24 的偏好生成.
store.put('bot-routine', plan.id, { ...plan, promptUpdatedAt: '2026-10-23T17:00:00.000Z' });
const task = workspace.runRoutineNow(research.botId, plan.id, 'digest');
// The run read the first item's page (synthetic record), so only that item shows 本次读过原文.
const read = { botId: research.botId, taskId: task.taskId, url: 'https://example.com/release-notes', title: '发布说明（合成）' };
store.put('web-evidence', 'web_digest_seed', {
  evidenceId: 'web_digest_seed', ...read, finalUrl: read.url, hash: 'seed', excerpt: '', readAt: new Date().toISOString(),
});
tasks.publishDigest(task.taskId, [
  {
    topic: 'AI 编程助手', title: '某编辑器发布后台代理，可以在云端跑测试再提交（合成）',
    body: '新版本把“让代理在云端改代码、跑测试、开合并请求”做成默认流程。',
    why: '你在评估要不要让助手直接改仓库，它的确认方式值得对照。',
    source: { url: 'https://example.com/release-notes', firsthand: true, verified: true, date: '2026-10-26' },
  },
  {
    topic: 'Agent 实践', title: '一篇团队复盘：代理改代码的返工率在第三周下降（合成）',
    body: '作者记录了三周里代理提交被退回的比例和原因。',
    why: '和你要求“提交前必须跑检查”的做法一致，可作为外部佐证。',
    source: { url: 'https://example.com/blog/agent-review', firsthand: false, verified: false, date: '2026-10-25' },
  },
]);
tasks.finish(task.taskId, 'succeeded', '第 1 期两条，见下方动态卡。');
// Separate chat so the success card and both missing-reply states can each be inspected at all three widths.
const fallbackBot = bots.create({ name: '动态异常助手（合成）', purpose: '验证已保存动态的失败状态' }, 'digest-fallback-bot').bot;
const saved = tasks.get(task.taskId).digest!;
for (const status of ['failed', 'cancelled'] as const) {
  const pending = tasks.send(fallbackBot.botId, `整理动态（${status}，合成）`, `digest-${status}`);
  tasks.publishDigest(pending.taskId, saved);
  tasks.finish(pending.taskId, status);
}
console.log(JSON.stringify({ botId: research.botId, taskId: task.taskId, fallbackBotId: fallbackBot.botId }));
store.close();
