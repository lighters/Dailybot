import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Information-architecture rules on the real app (Design.md 入口清单). Usage: node e2e-ia.mjs <out dir>.
// Exits 1 when a rule fails, so a header like the one issue #4 step 1 shipped (tool buttons in the chat header,
// two drawers, tab bars inside the panel, an icon duplicating an entry) cannot be released again.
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
// Mirrors PANEL_SECTIONS in web/src/panel.ts: the one control that opens each kind of panel content.
const SECTIONS = [
  { entry: '.bot-heading', title: '助手详情', titled: false },
  { entry: '.rail-results', title: '成果', titled: true },
];

// The rail lives in the phone drawer (off-screen, not hidden), so a rail entry is reached through the menu there.
async function press(page, entry) {
  const inDrawer = entry.startsWith('.rail') && await page.locator('.mobile-menu').isVisible();
  if (inDrawer && !(await page.locator('.sidebar.open').count())) await page.locator('.mobile-menu').click();
  await page.locator(entry).click();
  await page.waitForTimeout(250);
}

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
  const run = { name, viewport, errors, sections: [] };

  // Rule 1: the chat header holds the menu and the assistant's identity, nothing else; no nav or icon-only tools.
  const header = await page.$$eval('.chat-header button', buttons => buttons
    .filter(b => getComputedStyle(b).display !== 'none')
    .map(b => ({ text: b.textContent.trim(), label: b.getAttribute('aria-label'), cls: b.className })));
  run.header = header;
  const extras = header.filter(b => !b.cls.includes('bot-heading') && b.label !== '打开 Bot 列表');
  if (extras.length) fail(name, 'header-only-identity', extras);
  if (await page.locator('.chat-header nav').count()) fail(name, 'header-has-nav', true);
  const botName = (await page.locator('.bot-heading strong').innerText()).trim();

  // Rule 2: each entry exists once and opens one panel whose content matches it; only that entry is pressed;
  // the panel has no tab bar and one close; nothing inside repeats the panel's title; pressing again closes.
  for (const section of SECTIONS) {
    if ((await page.locator(section.entry).count()) !== 1) fail(name, 'one-control-per-destination', section.entry);
    await press(page, section.entry);
    await page.waitForSelector('.side-panel');
    const panels = await page.locator('aside').count();
    const label = await page.locator('.side-panel').getAttribute('aria-label');
    const titles = await page.locator('.side-panel .panel-title').allInnerTexts();
    const pressed = await page.$$eval('[aria-pressed="true"]', els => els.map(el => el.className));
    const innerTabs = await page.locator('.side-panel nav, .side-panel [role="tablist"]').count();
    const closes = await page.locator('.side-panel [aria-label="关闭面板"]').count();
    const headings = (await page.locator('.side-panel .panel-scroll :is(h2,h3,h4)').allInnerTexts()).map(t => t.trim());
    const identity = section.titled ? '' : (await page.locator('.side-panel .panel-name').innerText()).trim();
    run.sections.push({ entry: section.entry, panels, label, titles, pressed, innerTabs, closes, headings, identity });
    if (panels !== 1) fail(name, 'one-panel', { entry: section.entry, panels });
    if (label !== section.title) fail(name, 'panel-labelled-as-destination', { entry: section.entry, label });
    if (section.titled ? titles.join() !== section.title : titles.length) fail(name, 'title-shown-once', { entry: section.entry, titles });
    if (!section.titled && identity !== botName) fail(name, 'assistant-page-headed-by-identity', { identity, botName });
    const others = SECTIONS.filter(s => s !== section).map(s => s.entry.slice(1));
    if (!pressed.some(cls => cls.includes(section.entry.slice(1))) || pressed.some(cls => others.some(o => cls.includes(o)))) {
      fail(name, 'only-open-entry-pressed', { entry: section.entry, pressed });
    }
    if (innerTabs) fail(name, 'no-inner-tab-bar', { entry: section.entry, innerTabs });
    if (closes !== 1) fail(name, 'one-close-button', { entry: section.entry, closes });
    if (headings.some(t => t === section.title || t.startsWith(`${section.title} `))) fail(name, 'no-heading-repeats-title', headings);
    await page.screenshot({ path: join(outDir, `ia-${section.title}-${name}.png`) });
    await press(page, section.entry);
    if (await page.locator('.side-panel').count()) fail(name, 'press-again-closes', section.entry);
  }

  // Rule 3: the assistant page keeps a fixed order, and its long lists open as sub-views with a way back.
  await press(page, '.bot-heading');
  const order = (await page.locator('.side-panel .panel-group h3').allInnerTexts()).map(t => t.trim());
  if (order.join(' ') !== '计划 资料 能力 最近运行') fail(name, 'page-order', order);
  await page.locator('.side-panel .panel-link', { hasText: '记忆' }).click();
  await page.waitForSelector('.memory-section');
  const back = page.locator('.side-panel [aria-label="返回详情"]');
  if ((await back.count()) !== 1 || (await page.locator('.side-panel .panel-profile').count())) fail(name, 'sub-view-has-back', true);
  // A sub-view is named once: either beside the back control or by its content's own heading, never both.
  const subTitles = (await page.locator('.side-panel .panel-subhead strong').allInnerTexts()).map(t => t.trim());
  const subHeadings = (await page.locator('.side-panel .panel-scroll :is(h2,h3,h4)').allInnerTexts()).map(t => t.trim());
  if (subTitles.some(t => subHeadings.some(h => h === t || h.startsWith(`${t} `)))) {
    fail(name, 'sub-view-named-once', { subTitles, subHeadings });
  }
  await page.screenshot({ path: join(outDir, `ia-记忆-${name}.png`) });
  await back.click();
  await page.waitForSelector('.side-panel .panel-profile');
  await page.locator('.side-panel [aria-label="关闭面板"]').click();

  // Rule 5 (设置分区, R2-16): 权限 is overview and revoke. Its section is named once, and it holds no grant control
  // (switch, picker, checkbox) and no link elsewhere: granting has its one place in 助手详情 → 能力 and 设置 → 电脑.
  await page.goto(`${base}/#settings/permissions`);
  await page.waitForSelector('.settings-pane h3');
  const navLabels = (await page.locator('.settings-nav button').allInnerTexts()).map(t => t.trim());
  if (new Set(navLabels).size !== navLabels.length) fail(name, 'settings-sections-unique', navLabels);
  const current = (await page.locator('.settings-nav [aria-current="page"]').allInnerTexts()).map(t => t.trim());
  const paneTitle = (await page.locator('.settings-pane h2').allInnerTexts()).map(t => t.trim());
  if (current.join() !== '权限' || paneTitle.join() !== '权限') fail(name, 'permissions-named-once', { current, paneTitle });
  const grantControls = await page.locator('.settings-pane :is([role="switch"], select, input, a)').count();
  if (grantControls) fail(name, 'permissions-has-no-grant-control', grantControls);
  const actions = (await page.locator('.settings-pane button:not(.settings-close)').allInnerTexts()).map(t => t.trim());
  if (actions.some(t => t !== '撤销' && t !== '关闭')) fail(name, 'permissions-only-revokes', actions);
  // The open section's pill is fully on screen, also in the phone's sideways-scrolling row.
  const pill = await page.locator('.settings-nav [aria-current="page"]').evaluate(el => {
    const box = el.getBoundingClientRect();
    const row = el.parentElement.getBoundingClientRect();
    return { left: box.left, right: box.right, rowLeft: Math.max(0, row.left), rowRight: Math.min(innerWidth, row.right) };
  });
  if (pill.left < pill.rowLeft - 1 || pill.right > pill.rowRight + 1) fail(name, 'open-section-in-view', pill);
  run.permissions = { navLabels, actions, pill };
  await page.screenshot({ path: join(outDir, `ia-权限-${name}.png`) });
  await page.locator('.settings-close').click();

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
