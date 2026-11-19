import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Review #79: an unfinished disconnect on a host seeded by seed-pending-disconnect.mts. Usage:
// The runner supplies the isolated host and output directory. Exercise settings and assistant details at three widths.
// Check matching status, the single route from assistant details to 应用连接, and its reachable 断开 action.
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
  if (actions.length) fail(name, 'pending-grant-has-no-resource-actions', actions);
  const panel = page.locator('.side-panel');
  const settings = panel.getByRole('link', { name: '应用连接', exact: true });
  const linksToSettings = await panel.locator('a[href="#settings/connections"]').count();
  if (linksToSettings !== 1) fail(name, 'single-route-to-settings', linksToSettings);
  if (await panel.getByRole('heading', { name: '连接', exact: true }).count() !== 1) fail(name, 'matching-subpage-title');
  const detailsScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (detailsScroll > 0) fail(name, 'details-horizontal-scroll', detailsScroll);
  await page.screenshot({ path: join(outDir, `pending-disconnect-details-${name}.png`) });
  if (await settings.count() === 1) {
    await settings.click();
    await page.getByRole('dialog').getByRole('heading', { name: '应用连接', exact: true }).waitFor();
    await row.getByRole('button', { name: '断开', exact: true }).waitFor();
  } else {
    fail(name, 'missing-settings-destination');
  }
  if (errors.length) fail(name, 'page-errors', errors);
  report.runs.push({ name, status, buttons, grant, actions, linksToSettings, settingsScroll, detailsScroll });
  await ctx.close();
}
await browser.close();
writeFileSync(join(outDir, 'pending-disconnect-e2e.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
process.exit(report.failures.length ? 1 : 0);
