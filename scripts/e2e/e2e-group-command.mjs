import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// 群里成员等确认的本机命令卡出现在群对话里（修复前哪里都看不到）。参数：种子 JSON、输出目录；
// 宿主取 DAILYBOT_E2E_BASE，数据目录取 DAILYBOT_E2E_DATA_DIR（隔离目录，脚本往 command_runs 写一行等确认的命令）。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const dataDir = process.env.DAILYBOT_E2E_DATA_DIR;
if (!dataDir) throw new Error('Set DAILYBOT_E2E_DATA_DIR to the isolated host data directory');
mkdirSync(out, { recursive: true });
const post = async (path, body) => (await fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})).json();
const get = async path => (await fetch(base + path)).json();
const group = await post('/api/groups', { requestId: `e2e-gcmd-${Date.now()}`, name: '命令验收组', memberBotIds: [seed.meeting] });
const sent = await post(`/api/groups/${group.groupId}/messages`, {
  content: '看一下磁盘还剩多少', requestId: `e2e-gcmd-m-${Date.now()}`, mentions: [seed.meeting],
});
for (let i = 0; i < 60; i += 1) {
  if (!['queued', 'running'].includes((await get(`/api/tasks/${sent.taskId}`)).status)) break;
  await new Promise(resolve => setTimeout(resolve, 250));
}
const member = (await get(`/api/groups/${group.groupId}/chat`)).delegatedTasks[0];
const now = new Date().toISOString();
const db = new DatabaseSync(join(dataDir, 'product.sqlite'));
db.prepare(`INSERT INTO command_runs(id, task_id, run_id, bot_id, origin, command, cwd, reason, flagged, status, decided_by,
  expires_at, output, output_truncated, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('e2e-gcmd', member.taskId, member.taskId, seed.meeting, 'delegation', 'df -h', '/', '看磁盘剩余空间', null,
    'pending_approval', null, null, '', 0, now, now);
db.close();

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = { widths: {} };
const failures = [];
for (const [width, height] of [[1280, 800], [375, 812]]) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', error => failures.push(`${width}: ${error.message}`));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
  await page.click('.group-item[aria-label^="打开群聊 命令验收组"]');
  await page.waitForSelector('.sidebar.open', { state: 'detached' });
  const card = page.locator('.command-card', { hasText: 'df -h' });
  const shown = await card.waitFor({ timeout: 10_000 }).then(() => true, () => false);
  results.widths[width] = { shown, text: shown ? (await card.textContent()).replace(/\s+/gu, ' ').slice(0, 120) : '' };
  if (!shown) failures.push(`${width}: 群里看不到等确认的命令卡`);
  await card.scrollIntoViewIfNeeded().catch(() => {});
  await page.screenshot({ path: `${out}/group-command-${width}.png` });
  await ctx.close();
}
await browser.close();
results.failures = failures;
writeFileSync(`${out}/group-command-e2e.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
