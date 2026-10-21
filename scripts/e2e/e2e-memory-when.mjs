import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R4-01: a memory can say when it applies; the details panel shows it and the next task freezes it.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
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
  const marker = Math.random().toString(36).slice(2, 6);
  const page = await (await browser.newContext({ viewport })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  if (name === 'phone') await page.click('.mobile-menu');
  await page.click('.bot-item[aria-label^="打开 会议助手"]');
  await page.click('.bot-heading');
  await page.click('.panel-link:has-text("记忆")');
  await page.click('button[aria-label="添加记忆"]');
  const form = page.locator('.memory-form');
  await form.locator('textarea').fill(`纪要用三段式 ${marker}`);
  await form.locator('label:has-text("什么时候用") input').fill('写会议纪要时');
  await page.screenshot({ path: `${out}/memory-when-form-${name}-20261021.png` });
  await form.locator('button:has-text("保存记忆")').click();
  const entry = page.locator('.memory-entry', { hasText: marker });
  await entry.waitFor();
  await entry.scrollIntoViewIfNeeded();
  const line = await entry.locator('small').textContent();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/memory-when-saved-${name}-20261021.png` });
  results[name] = { line, overflow, errors };
  if (!line?.startsWith('适用：写会议纪要时') || overflow > 0 || errors.length) failures.push(name);
}
const memories = (await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()).memories;
results.api = memories.map(m => ({ content: m.content, when: m.when }));
await browser.close();
writeFileSync(`${out}/memory-when-e2e-20261021.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
