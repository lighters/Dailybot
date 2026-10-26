import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// 2026-10-27: opening a group's card from 待处理 scrolls to the host's reply that holds it, not to the latest message.
// Seed: seed.mts, then seed-group-question.mts <dir>, whose JSON is the first argument; then start the host. The script
// sends a few more group messages so the card is out of view, then opens it from 待处理.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const failures = [];
const results = {};
const json = async (path, body) => (await fetch(`${base}${path}`, body ? {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
} : undefined)).json();
for (let i = 0; i < 6; i++) {
  await json(`/api/groups/${seed.groupId}/messages`, { content: `后续消息 ${i + 1}（合成验收）`, clientRequestId: `later-${i}` });
  for (let wait = 0; wait < 40; wait++) {
    const chat = await json(`/api/groups/${seed.groupId}/chat`);
    if (!chat.tasks.some(task => ['queued', 'running'].includes(task.status))) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
for (const [name, width, height] of [['1280', 1280, 720], ['375', 375, 812]]) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.waitForSelector('#chat-composer');
  if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
  await page.locator('.rail-pending').click();
  await page.locator('.pending-panel .result-open', { hasText: '整理前需要确认' }).click();
  await page.locator('.question-card').waitFor();
  await page.waitForTimeout(800);
  const focused = await page.evaluate(() => document.activeElement?.id ?? '');
  const cardVisible = await page.locator('.question-card').evaluate(card => {
    const box = card.getBoundingClientRect();
    return box.top < window.innerHeight && box.bottom > 0;
  });
  const banner = await page.locator('[role=alert]').allInnerTexts();
  await page.screenshot({ path: `${out}/pending-group-${name}.png` });
  results[name] = { focused, cardVisible, banner, errors };
  if (focused !== `task-message-${seed.taskId}-assistant` || !cardVisible || banner.length || errors.length) failures.push(name);
}
await browser.close();
writeFileSync(`${out}/pending-group-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
