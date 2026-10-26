import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// 2026-10-27: opening a card from 待处理 whose reply is older than the chat's first page loads more of the chat and
// focuses it, instead of doing nothing. Seed: seed.mts, then seed-older-card.mts <dir>, whose JSON is the first argument.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
for (const [name, width, height] of [['1280', 1280, 720], ['375', 375, 812]]) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.waitForSelector('#chat-composer');
  if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
  await page.locator('.rail-pending').click();
  await page.locator('.pending-panel .result-open', { hasText: '周会改到周二' }).click();
  await page.waitForTimeout(2000);
  const focused = await page.evaluate(() => document.activeElement?.id ?? '');
  const notice = await page.locator('.history-notice').allInnerTexts();
  const alert = await page.locator('[role=alert]').allInnerTexts();
  await page.screenshot({ path: `${out}/open-older-${name}.png` });
  results[name] = { focused, notice, alert, errors };
  if (focused !== `task-message-${seed.taskId}-assistant` || errors.length) failures.push(name);
  await page.context().close();
}
await browser.close();
writeFileSync(`${out}/open-older-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
