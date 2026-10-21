import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Information-architecture rules on the real app (Design.md 入口清单). Usage: node e2e-ia.mjs <out dir>.
// Exits 1 when a rule fails, so the nightly run cannot release a header like the one issue #4 step 1 shipped:
// two drawers, three tab bars, an icon duplicating an entry, and labels that did not match what they opened.
const outDir = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, viewports: [], failures: [] };
const fail = (viewport, rule, detail) => report.failures.push({ viewport, rule, detail });

const VIEWPORTS = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1000 }],
  ['phone', { width: 375, height: 812 }],
];

for (const [name, viewport] of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.waitForSelector('.chat-header');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(outDir, `ia-header-${name}.png`), clip: { x: 0, y: 0, width: viewport.width, height: 120 } });
  const run = { name, viewport, errors, entries: [] };

  // Rule 1: the header holds exactly the panel entries plus the menu and the assistant's name; no icon-only extras.
  const header = await page.$$eval('.chat-header button', buttons => buttons
    .filter(b => getComputedStyle(b).display !== 'none')
    .map(b => ({
      text: b.textContent.trim(),
      label: b.getAttribute('aria-label'),
      icon: !b.textContent.trim() && Boolean(b.querySelector('svg')),
    })));
  run.header = header;
  const iconOnly = header.filter(b => b.icon && b.label !== '打开 Bot 列表');
  if (iconOnly.length) fail(name, 'header-icon-only', iconOnly.map(b => b.label));
  const entries = await page.$$eval('.header-entries .header-entry', buttons => buttons.map(b => b.textContent.trim()));
  if (new Set(entries).size !== entries.length) fail(name, 'duplicate-entry-label', entries);

  // Rule 2: every entry opens one panel whose title contains the entry's text; only that entry is pressed;
  // the panel has no tab bar of its own; pressing the entry again closes it.
  const destinations = new Map();
  for (const entry of entries) {
    const button = page.locator('.header-entries .header-entry', { hasText: entry });
    await button.click();
    await page.waitForSelector('.side-panel');
    await page.waitForTimeout(250);
    const panels = await page.locator('aside').count();
    const title = await page.locator('.side-panel .panel-title').innerText();
    const pressed = await page.locator('.chat-header [aria-pressed="true"]').allInnerTexts();
    const innerTabs = await page.locator('.side-panel nav, .side-panel [role="tablist"]').count();
    const closes = await page.locator('.side-panel [aria-label="关闭面板"]').count();
    const edits = await page.locator('.side-panel [aria-label="编辑助手"]').count();
    // The panel's title is the entry name; a heading inside that repeats it (成果 above "成果 2") is the same name twice.
    const repeated = (await page.locator('.side-panel .panel-scroll :is(h2,h3,h4)').allInnerTexts())
      .map(t => t.trim()).filter(t => t === title || t.startsWith(`${title} `));
    if (repeated.length) fail(name, 'no-heading-repeats-title', { entry, repeated });
    run.entries.push({ entry, title, panels, pressed: pressed.map(t => t.trim()), innerTabs, closes, edits });
    // 编辑助手 belongs to 详情 only: the old panel showed it above every tab.
    if (edits !== (entry === '详情' ? 1 : 0)) fail(name, 'edit-action-only-in-details', { entry, edits });
    if (panels !== 1) fail(name, 'one-panel', { entry, panels });
    if (!title.includes(entry)) fail(name, 'entry-name-matches-title', { entry, title });
    if (pressed.filter(t => t === entry).length !== 1 || pressed.some(t => entries.includes(t) && t !== entry)) {
      fail(name, 'only-open-entry-pressed', { entry, pressed });
    }
    if (innerTabs) fail(name, 'no-inner-tab-bar', { entry, innerTabs });
    if (closes !== 1) fail(name, 'one-close-button', { entry, closes });
    if (destinations.has(title)) fail(name, 'duplicate-destination', { entry, title, also: destinations.get(title) });
    destinations.set(title, entry);
    await page.screenshot({ path: join(outDir, `ia-${entry}-${name}.png`) });
    await button.click();
    await page.waitForTimeout(250);
    if (await page.locator('.side-panel').count()) fail(name, 'press-again-closes', entry);
  }

  // Rule 3: the assistant's name is the declared second way into 详情 and nothing else opens a panel.
  await page.locator('.bot-heading').click();
  await page.waitForSelector('.side-panel');
  const viaName = await page.locator('.side-panel .panel-title').innerText();
  if (viaName !== '助手详情') fail(name, 'declared-secondary-entry', viaName);
  await page.locator('.side-panel [aria-label="关闭面板"]').click();

  // Rule 4: no horizontal scroll, header text at least 12px, no page errors.
  run.hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  run.minFont = await page.evaluate(() =>
    Math.min(...[...document.querySelectorAll('.chat-header *')].map(el => parseFloat(getComputedStyle(el).fontSize)).filter(Boolean)));
  if (run.hScroll > 0) fail(name, 'horizontal-scroll', run.hScroll);
  if (run.minFont < 12) fail(name, 'header-font-size', run.minFont);
  if (errors.length) fail(name, 'page-errors', errors);
  report.viewports.push(run);
  await ctx.close();
}
await browser.close();
writeFileSync(join(outDir, 'ia-e2e.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.failures.length ? report.failures : { ok: true, viewports: report.viewports.length }, null, 2));
process.exit(report.failures.length ? 1 : 0);
