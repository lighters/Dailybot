import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Settings → 联网搜索 on an isolated host (search-settings-host.mts): providers listed, key form opens as a
// password field with focus indicator. No key is submitted, so nothing reaches a search provider.
// Usage: node e2e-search-settings.mjs <outDir>
const [outDir] = process.argv.slice(2);
if (!outDir) {
  console.error('用法：e2e-search-settings.mjs <outDir>');
  process.exit(2);
}
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261021';
const report = { base, runs: [], failures: [] };
const viewports = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1080 }],
  ['phone', { width: 375, height: 812 }],
];
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
try {
  for (const [name, viewport] of viewports) {
    const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
    try {
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(String(e)));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
      await page.goto(`${base}/#settings/search`);
      const card = page.locator('.settings-group', { hasText: '联网搜索' });
      await card.locator('.connector-row').first().waitFor();
      await card.scrollIntoViewIfNeeded();
      const rows = (await card.locator('.connector-row strong').allInnerTexts()).map(t => t.trim());
      await card.locator('.connector-row', { hasText: 'Tavily' }).getByRole('button', { name: '连接' }).click();
      const field = card.locator('input[type="password"]');
      const passwordField = await field.count();
      await field.focus();
      const focusVisible = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== 'none');
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(outDir, `search-settings-${name}-${stamp}.png`) });
      const hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      report.runs.push({ name, viewport, errors, rows, passwordField, focusVisible, hScroll });
      if (!['Tavily', 'Brave Search', 'DeepSeek'].every(provider => rows.includes(provider))) {
        report.failures.push(`${name}: missing expected providers (${rows.join(',')})`);
      }
      if (passwordField !== 1) report.failures.push(`${name}: expected 1 password field, got ${passwordField}`);
      if (!focusVisible) report.failures.push(`${name}: password field focus outline missing`);
      if (hScroll > 0) report.failures.push(`${name}: horizontal scroll (${hScroll})`);
      if (errors.length) report.failures.push(`${name}: page/console errors`);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  writeFileSync(join(outDir, `search-settings-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
}
console.log(JSON.stringify(report, null, 2));
if (report.failures.length) process.exit(1);
