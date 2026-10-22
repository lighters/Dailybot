import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-19: the plan form's "新邮件到达时" option and the plan rows that wait for mail (seed: seed-mail-trigger.mts).
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4410';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const viewports = [
  ['desktop', { width: 1280, height: 800 }],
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
  const row = page.locator('.panel-row', { hasText: '会议纪要' });
  await row.waitFor();
  const rows = await page.locator('.panel-row-main').allTextContents();
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${out}/mail-trigger-rows-${name}.png` });
  await page.click('button[aria-label="添加计划"]');
  const form = page.locator('.details-form');
  await form.locator('label:has-text("执行计划") select').selectOption('mail');
  const folder = form.locator('label:has-text("邮箱文件夹") select');
  await folder.locator('option[value="INBOX"]').waitFor({ state: 'attached' });
  const folders = await folder.locator('option').allTextContents();
  await folder.selectOption('INBOX');
  await form.locator('label:has-text("收件人") input').fill('+minutes');
  await form.locator('label:has-text("主题包含") input').fill('纪要');
  const preview = await form.locator('.routine-preview').count();
  const timeField = await form.locator('label:has-text("执行时间")').count();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await form.locator('label:has-text("收件人") input').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${out}/mail-trigger-editor-${name}.png` });
  // Opening the saved mail plan: the run-now slot holds 试一下, and no second run button.
  await page.click('button[aria-label="返回详情"]');
  await row.locator('.panel-row-main').click();
  const actions = await page.locator('.routine-last-run-actions button').allTextContents();
  const mode = await page.locator('.details-form label:has-text("执行计划") select').inputValue();
  results[name] = { rows, folders, preview, timeField, overflow, actions, mode, errors };
  const ok = rows.some(text => text.includes('等邮件：收件箱 · 收件人 +minutes'))
    && rows.some(text => text.includes('已不再授权'))
    && folders.includes('收件箱') && preview === 0 && timeField === 0 && overflow <= 0
    && actions.includes('试一下') && !actions.includes('现在运行一次') && mode === 'mail' && errors.length === 0;
  if (!ok) failures.push(name);
}
await browser.close();
writeFileSync(`${out}/mail-trigger-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
