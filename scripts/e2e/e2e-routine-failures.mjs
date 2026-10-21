import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// A plan that failed three times in a row paused itself; its row in 助手详情 says why and what to do.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
for (const [name, width, height] of [['desktop', 1280, 720], ['wide', 1920, 1080], ['phone', 375, 812]]) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(bot => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', bot);
  }, seed.bot);
  await page.goto(base);
  await page.click('.bot-heading');
  const row = page.locator('.panel-row', { hasText: '项目晨报（合成）' });
  await row.waitFor();
  await row.scrollIntoViewIfNeeded();
  // On a phone the panel slides in; shoot once it has settled.
  await page.waitForTimeout(600);
  const text = await row.innerText();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/routine-failures-${name}-20261022.png` });
  results[name] = { text, overflow, errors };
  if (!text.includes('连续 3 次没有完成') || overflow > 0 || errors.length) failures.push(name);
}
await browser.close();
writeFileSync(`${out}/routine-failures-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
