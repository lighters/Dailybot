import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// The first screen on an empty data directory: one way to connect a model, not two. Run against a host with a fresh
// data directory (no seed), since the welcome card only shows before the first message.
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
for (const [name, width, height] of [['desktop', 1280, 720], ['wide', 1920, 1080], ['phone', 375, 812]]) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.locator('.connect-card').waitFor();
  const connect = page.getByRole('button', { name: /^(连接模型|输入邀请码)$/u });
  const before = await connect.count();
  await page.screenshot({ path: `${out}/first-run-${name}-20261022.png` });
  // After "先用模拟模式看看" the card is gone and the strip keeps the only way to connect.
  await page.click('.connect-card-actions button:not(.primary)');
  const after = await connect.count();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  results[name] = { before, after, overflow, errors };
  if (before !== 1 || after !== 1 || overflow > 0 || errors.length) failures.push(name);
}
await browser.close();
writeFileSync(`${out}/first-run-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
