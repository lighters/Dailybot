import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-06 slice: the plan form shows the next few run times as the schedule is set, before saving.
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const viewports = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1080 }],
  ['phone', { width: 375, height: 812 }],
];
for (const [name, viewport] of viewports) {
  const page = await (await browser.newContext({ viewport })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  if (name === 'phone') await page.click('.mobile-menu');
  await page.click('.bot-item[aria-label^="打开 会议助手"]');
  await page.click('.bot-heading');
  await page.click('button[aria-label="添加例行任务"]');
  const form = page.locator('.details-form');
  await form.locator('label:has-text("执行计划") select').selectOption('workdays');
  await form.locator('label:has-text("执行时间") input').fill('09:00');
  const preview = form.locator('.routine-preview');
  await preview.waitFor();
  const workdays = await preview.textContent();
  await form.locator('label:has-text("执行时间") input').fill('9点');
  const hiddenWhileInvalid = (await preview.count()) === 0;
  await form.locator('label:has-text("执行时间") input').fill('09:00, 18:00');
  await preview.scrollIntoViewIfNeeded();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/routine-preview-${name}-20261021.png` });
  results[name] = { workdays, twice: await preview.textContent(), hiddenWhileInvalid, overflow, errors };
  if (!workdays?.startsWith('接下来：') || !hiddenWhileInvalid || overflow > 0 || errors.length) failures.push(name);
}
await browser.close();
writeFileSync(`${out}/routine-preview-e2e-20261021.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
