import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Expandable desktop rail (issue #4, direction B): collapsed by default, expands to names, the choice survives a
// reload, keyboard reachable; the phone drawer is unchanged. Usage: node e2e-rail.mjs <out dir>
const [outDir] = process.argv.slice(2);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261020';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base };
const width = page => page.evaluate(() => document.querySelector('.sidebar').getBoundingClientRect().width);
const hScroll = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, colorScheme: 'light', deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.goto(base);
await page.waitForSelector('.sidebar .bot-item');
report.collapsedWidth = await width(page);
report.namesVisibleCollapsed = await page.locator('.bot-item-text').first().isVisible();
await page.screenshot({ path: join(outDir, `rail-collapsed-desktop-${stamp}.png`) });
// Keyboard: focus the toggle and press Enter.
await page.locator('.rail-toggle').focus();
report.toggleFocusVisible = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== 'none');
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
report.expandedWidth = await width(page);
report.namesVisibleExpanded = await page.locator('.bot-item-text').first().isVisible();
report.names = await page.locator('.bot-item-text').allInnerTexts();
report.hScrollExpanded = await hScroll(page);
await page.screenshot({ path: join(outDir, `rail-expanded-desktop-${stamp}.png`) });
await page.reload();
await page.waitForSelector('.sidebar .bot-item');
await page.waitForTimeout(300);
report.expandedAfterReload = (await width(page)) > 200;
await page.locator('.rail-toggle').click();
await page.waitForTimeout(400);
report.collapsedAgainWidth = await width(page);
report.errors = errors;
await ctx.close();

const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: 'light', deviceScaleFactor: 1 });
const mobile = await phone.newPage();
await mobile.goto(base);
await mobile.waitForSelector('.chat-header');
report.phoneToggleVisible = await mobile.locator('.rail-toggle').isVisible();
await mobile.locator('.mobile-menu').click();
await mobile.waitForTimeout(400);
report.phoneDrawerNames = await mobile.locator('.bot-item-text').first().isVisible();
report.phoneHScroll = await hScroll(mobile);
await mobile.screenshot({ path: join(outDir, `rail-drawer-phone-${stamp}.png`) });
await phone.close();
await browser.close();
writeFileSync(join(outDir, `rail-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
