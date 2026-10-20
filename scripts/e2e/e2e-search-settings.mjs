import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Settings → 连接 → 联网搜索 on an isolated host: both services listed, the key form opens as a password field.
// No key is submitted, so nothing reaches a search provider. Usage: node e2e-search-settings.mjs <out dir>
const [outDir] = process.argv.slice(2);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261021';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, runs: [] };
for (const [name, viewport] of [['desktop', { width: 1280, height: 720 }], ['phone', { width: 375, height: 812 }]]) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(`${base}/#settings/connections`);
  await page.waitForSelector('text=联网搜索');
  const card = page.locator('.settings-group', { hasText: '联网搜索' });
  await card.scrollIntoViewIfNeeded();
  const rows = await card.locator('.connector-row strong').allInnerTexts();
  await card.locator('.connector-row', { hasText: 'Tavily' }).getByRole('button', { name: '连接' }).click();
  const field = card.locator('input[type="password"]');
  const passwordField = await field.count();
  await field.focus();
  const focusVisible = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== 'none');
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(outDir, `search-settings-${name}-${stamp}.png`) });
  const hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  report.runs.push({ name, viewport, errors, rows, passwordField, focusVisible, hScroll });
  await ctx.close();
}
await browser.close();
writeFileSync(join(outDir, `search-settings-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
