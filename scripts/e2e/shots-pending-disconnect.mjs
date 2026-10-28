import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Review #79: an unfinished disconnect on a host seeded by seed-pending-disconnect.mts. Usage:
// node shots-pending-disconnect.mjs <out dir>. Settings → 连接 and Daily's 助手详情 → 连接 at 1280 / 1920 / 375.
// Exits 1 when a line does not say 断开未完成, Settings has no 断开, 助手详情 offers anything but 去连接, or the page
// scrolls sideways. Changes nothing.
const outDir = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const PENDING = '断开未完成，请重试断开';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, runs: [], failures: [] };
const fail = (run, rule, detail) => report.failures.push({ run, rule, detail });
const RUNS = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1000 }],
  ['phone', { width: 375, height: 812 }],
];

for (const [name, viewport] of RUNS) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(`${base}/#settings/connections`);
  const row = page.locator('.settings-pane .connector-row', { hasText: 'GitHub' });
  await row.waitFor();
  const status = (await row.locator('small').first().innerText()).trim();
  const buttons = (await row.locator('button').allInnerTexts()).map(text => text.trim());
  if (status !== PENDING) fail(name, 'settings-says-pending', status);
  if (!buttons.includes('断开')) fail(name, 'settings-keeps-disconnect', buttons);
  const settingsScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (settingsScroll > 0) fail(name, 'settings-horizontal-scroll', settingsScroll);
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(outDir, `pending-disconnect-settings-${name}.png`) });

  await page.locator('.settings-close').click();
  if (name === 'phone') {
    await page.click('.mobile-menu');
    await page.click('.bot-item[aria-label^="打开 Daily"]');
  }
  await page.locator('.bot-heading').click();
  await page.locator('.side-panel .panel-link', { hasText: '连接' }).click();
  const line = page.locator('.side-panel .connector-row', { hasText: 'GitHub' });
  await line.waitFor();
  const grant = (await line.locator('small').first().innerText()).trim();
  if (grant !== PENDING) fail(name, 'details-says-pending', grant);
  const actions = (await line.locator('a, button').allInnerTexts()).map(text => text.trim());
  if (actions.join('|') !== '去连接') fail(name, 'details-links-to-connections', actions);
  const detailsScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (detailsScroll > 0) fail(name, 'details-horizontal-scroll', detailsScroll);
  await page.screenshot({ path: join(outDir, `pending-disconnect-details-${name}.png`) });
  if (errors.length) fail(name, 'page-errors', errors);
  report.runs.push({ name, status, buttons, grant, actions, settingsScroll, detailsScroll });
  await ctx.close();
}
await browser.close();
writeFileSync(join(outDir, 'pending-disconnect-e2e.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
process.exit(report.failures.length ? 1 : 0);
