import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
async function page(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return p;
}
// R2-09 step 1: 存入资料 on the seeded result → the card says so → the Library lists it with its source.
const d = await page({ width: 1280, height: 720 });
await d.goto(base);
await d.waitForSelector('.bot-item');
await d.click('.rail-results');
// The seeded result is an automatic candidate; since #26 candidates sit in a closed 候选 section under 已保存.
await d.waitForSelector('.results-candidates');
await d.$eval('.results-candidates', (e) => { e.open = true; });
await d.click('.result-entry:has-text("项目晨报")');
await d.waitForSelector('.deliverable-card [aria-haspopup="menu"]');
await d.screenshot({ path: `${out}/result-library-before-desktop-20261021.png` });
await d.click('.deliverable-card [aria-haspopup="menu"]');
await d.click('.deliverable-card [role="menuitem"]:has-text("存入资料")');
const SAVED = '.deliverable-card [role="menuitem"]:has-text("已存入资料")';
await d.waitForSelector(SAVED, { state: 'attached' });
results.cardActions = await d.$eval('.deliverable-card .task-artifact-actions', (e) => e.textContent);
await d.screenshot({ path: `${out}/result-library-saved-desktop-20261021.png` });
// The keyboard steps over the disabled 已存入资料: from 下载文档 the next stop is the item after it.
await d.click('.deliverable-card [aria-haspopup="menu"]');
await d.locator('.deliverable-card .more-menu:not([hidden]) [role="menuitem"]', { hasText: '下载文档' }).focus();
await d.keyboard.press('ArrowDown');
results.afterDownload = await d.evaluate(() => document.activeElement?.textContent);
await d.keyboard.press('Escape');
const stepsOverDisabled = Boolean(results.afterDownload) && !/^(下载文档|已存入资料)/u.test(results.afterDownload);
await d.click('.bot-heading');
await d.click('.panel-group-heading:has(h3:has-text("资料")) .panel-more');
await d.waitForSelector('.library-row:has-text("项目晨报")');
results.row = await d.$eval('.library-row:has-text("项目晨报")', (e) => e.textContent);
await d.click('.library-row:has-text("项目晨报")');
await d.waitForSelector('.details-note-content');
results.noteStart = await d.$eval('.details-note-content', (e) => e.textContent.slice(0, 20));
await d.screenshot({ path: `${out}/result-library-note-desktop-20261021.png` });
const details = await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json();
results.saved = details.library
  .filter((n) => n.fromResult)
  .map((n) => ({ title: n.title, fileName: n.fileName, fromResult: n.fromResult }));
// Phone: the action row wraps without horizontal scroll.
const m = await page({ width: 375, height: 812 });
await m.goto(base);
await m.waitForSelector('.bot-item');
await m.click('.mobile-menu');
await m.click('.bot-item[aria-label^="打开 会议助手"]');
await m.waitForSelector(SAVED, { state: 'attached' });
await m.$eval('.deliverable-card', (e) => e.scrollIntoView({ block: 'center' }));
await m.waitForTimeout(300);
await m.screenshot({ path: `${out}/result-library-saved-phone-20261021.png` });
results.phone = {
  horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
  savedFont: await m.$eval(SAVED, (e) => getComputedStyle(e).fontSize),
  // Before any panel has opened, the chat's file input stays hidden (its style must not wait for the details chunk).
  fileInputWidth: await m.$eval('.library-file-input', (e) => e.getBoundingClientRect().width),
};
writeFileSync(`${out}/result-library-e2e-20261021.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
if (!stepsOverDisabled) process.exit(1);
