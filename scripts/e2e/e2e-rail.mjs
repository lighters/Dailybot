import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Expandable desktop rail (issue #4, direction B): collapsed by default, expands to names, the choice survives a
// reload, keyboard reachable; the phone drawer opens from .mobile-menu and closes via .rail-toggle. Usage: node e2e-rail.mjs <out dir>
const [outDir] = process.argv.slice(2);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261020';

mkdirSync(outDir, { recursive: true });
const failures = [];
const errors = [];
const report = { base, errors, failures };
const width = page => page.evaluate(() => document.querySelector('.sidebar').getBoundingClientRect().width);
const hScroll = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, colorScheme: 'light', deviceScaleFactor: 1 });
  try {
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.waitForSelector('.sidebar .bot-item');
    report.collapsedWidth = await width(page);
    report.namesVisibleCollapsed = await page.locator('.bot-item-text').first().isVisible();
    await page.screenshot({ path: join(outDir, `rail-collapsed-desktop-${stamp}.png`) });
    if (report.collapsedWidth >= 100) failures.push('desktop-collapsed-width-unexpected');
    if (report.namesVisibleCollapsed) failures.push('names-visible-when-collapsed');

    // Keyboard: focus the toggle and press Enter.
    await page.locator('.rail-toggle').focus();
    report.toggleFocusVisible = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement);
      return style.outlineStyle !== 'none' && style.outlineWidth !== '0px';
    });
    if (!report.toggleFocusVisible) failures.push('toggle-focus-not-visible');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.sidebar')?.classList.contains('expanded'));
    await page.waitForTimeout(300);
    report.expandedWidth = await width(page);
    report.namesVisibleExpanded = await page.locator('.bot-item-text').first().isVisible();
    report.names = await page.locator('.bot-item-text').allInnerTexts();
    report.hScrollExpanded = await hScroll(page);
    await page.screenshot({ path: join(outDir, `rail-expanded-desktop-${stamp}.png`) });
    if (report.expandedWidth < 200) failures.push('desktop-did-not-expand');
    if (!report.namesVisibleExpanded || !report.names.includes('Daily')) failures.push('names-not-visible-when-expanded');
    if (report.hScrollExpanded > 0) failures.push('desktop-expanded-horizontal-scroll');

    await page.reload();
    await page.waitForSelector('.sidebar .bot-item');
    await page.waitForTimeout(300);
    report.expandedAfterReload = (await width(page)) > 200;
    if (!report.expandedAfterReload) failures.push('expanded-state-lost-after-reload');

    await page.locator('.rail-toggle').click();
    await page.waitForFunction(() => !document.querySelector('.sidebar')?.classList.contains('expanded'));
    await page.waitForTimeout(300);
    report.collapsedAgainWidth = await width(page);
    if (report.collapsedAgainWidth >= 100) failures.push('desktop-did-not-collapse');
  } finally {
    await ctx.close();
  }

  const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: 'light', deviceScaleFactor: 1 });
  try {
    const mobile = await phone.newPage();
    mobile.on('pageerror', e => errors.push(String(e)));
    await mobile.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await mobile.goto(base);
    await mobile.waitForSelector('.chat-header');
    report.phoneToggleVisible = await mobile.locator('.rail-toggle').isVisible();
    if (report.phoneToggleVisible) failures.push('phone-toggle-visible-when-drawer-closed');

    await mobile.locator('.mobile-menu').click();
    await mobile.waitForSelector('.sidebar.open');
    await mobile.waitForTimeout(300);
    report.phoneDrawerNames = await mobile.locator('.bot-item-text').first().isVisible();
    report.phoneDrawerToggleVisible = await mobile.locator('.sidebar.open .rail-toggle').isVisible();
    report.phoneHScroll = await hScroll(mobile);
    await mobile.screenshot({ path: join(outDir, `rail-drawer-phone-${stamp}.png`) });
    if (!report.phoneDrawerNames) failures.push('phone-drawer-names-hidden');
    if (!report.phoneDrawerToggleVisible) failures.push('phone-drawer-close-toggle-hidden');
    if (report.phoneHScroll > 0) failures.push('phone-horizontal-scroll');

    await mobile.locator('.sidebar.open .rail-toggle').click();
    await mobile.waitForFunction(() => !document.querySelector('.sidebar')?.classList.contains('open'));
    report.phoneDrawerClosedAfterToggle = (await mobile.locator('.sidebar.open').count()) === 0;
    if (!report.phoneDrawerClosedAfterToggle) failures.push('phone-drawer-did-not-close');
  } finally {
    await phone.close();
  }
} finally {
  await browser.close();
}

if (errors.length) failures.push(`pageerror:${errors.length}`);
writeFileSync(join(outDir, `rail-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
if (failures.length) process.exit(1);
