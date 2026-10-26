import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// 2026-10-27: opening a group's card from 待处理 scrolls to where the card is: a host's question card under its reply, a
// member's command card under the message that started the host's task. Seed: seed.mts, then seed-group-question.mts
// <dir>, whose JSON is the first argument; start the host on that directory and set DAILYBOT_E2E_DATA_DIR to it (the
// script writes one pending command row, as e2e-group-command.mjs does). Later messages push both cards out of view.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const dataDir = process.env.DAILYBOT_E2E_DATA_DIR;
if (!dataDir) throw new Error('Set DAILYBOT_E2E_DATA_DIR to the isolated host data directory');
const failures = [];
const results = {};
async function call(path, body) {
  const response = await fetch(`${base}${path}`, body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : undefined);
  const data = await response.json();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${JSON.stringify(data)}`);
  return data;
}
async function settle(taskId) {
  for (let wait = 0; wait < 60; wait++) {
    if (!['queued', 'running'].includes((await call(`/api/tasks/${taskId}`)).status)) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
const meeting = (await call('/api/groups')).groups.find(listing => listing.group.groupId === seed.groupId).members[0];
const host = (await call('/api/bots')).bots.find(bot => bot.isMain);
// A member's command waiting for approval, written the way the host writes it.
const asked = await call(`/api/groups/${seed.groupId}/messages`, {
  content: '看一下磁盘还剩多少（合成验收）', requestId: 'pending-group-command', mentions: [meeting.botId],
});
await settle(asked.taskId);
const member = (await call(`/api/groups/${seed.groupId}/chat`)).delegatedTasks.find(task => task.parentTaskId === asked.taskId);
const now = new Date().toISOString();
const db = new DatabaseSync(join(dataDir, 'product.sqlite'));
db.prepare(`INSERT INTO command_runs(id, task_id, run_id, bot_id, origin, command, cwd, reason, flagged, status, decided_by,
  expires_at, output, output_truncated, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  .run('pending-group-cmd', member.taskId, member.taskId, meeting.botId, 'delegation', 'df -h', '/', '看磁盘剩余空间', null,
    'pending_approval', null, null, '', 0, now, now);
db.prepare('INSERT INTO events(key, type, bot_id, task_id, data, created_at) VALUES(?,?,?,?,?,?)')
  .run(null, 'command.updated', host.botId, member.taskId, JSON.stringify({ id: 'pending-group-cmd', status: 'pending_approval' }), now);
db.close();
for (let i = 0; i < 6; i++) {
  const later = await call(`/api/groups/${seed.groupId}/messages`, { content: `后续消息 ${i + 1}（合成验收）`, requestId: `later-${i}` });
  await settle(later.taskId);
}
results.messages = (await call(`/api/groups/${seed.groupId}/chat`)).messages.length;
const targets = [
  { name: 'question', row: '整理前需要确认', card: '.question-card', focus: `task-message-${seed.taskId}-assistant` },
  { name: 'command', row: 'df -h', card: '.command-card', focus: `task-message-${asked.taskId}-user` },
];
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
for (const [width, height] of [[1280, 720], [1920, 1080], [375, 812]]) {
  for (const target of targets) {
    const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.waitForSelector('#chat-composer');
    if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
    await page.locator('.rail-pending').click();
    await page.locator('.pending-panel .result-open', { hasText: target.row }).click();
    await page.locator(target.card).first().waitFor();
    await page.waitForTimeout(900);
    const focused = await page.evaluate(() => document.activeElement?.id ?? '');
    const cardVisible = await page.locator(target.card).first().evaluate(card => {
      const box = card.getBoundingClientRect();
      return box.top < window.innerHeight && box.bottom > 0;
    });
    const banner = await page.locator('[role=alert]').allInnerTexts();
    await page.screenshot({ path: `${out}/pending-group-${target.name}-${width}.png` });
    const key = `${target.name}-${width}`;
    results[key] = { focused, cardVisible, banner, errors };
    if (focused !== target.focus || !cardVisible || banner.length || errors.length) failures.push(key);
    await page.context().close();
  }
}
await browser.close();
writeFileSync(`${out}/pending-group-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ messages: results.messages, failures }));
if (failures.length) process.exit(1);
