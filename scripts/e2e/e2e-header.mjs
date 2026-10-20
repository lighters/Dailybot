import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Header work entries (issue #4, direction B step 1): each entry opens its panel and marks itself pressed, on a
// 1280px desktop and a 375px phone. Usage: node e2e-header.mjs <out dir> <label>; label "before" only screenshots.
const [outDir, label = 'after'] = process.argv.slice(2);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261020';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, label, runs: [] };
const PANELS = { 成果: '.task-drawer', 记录: '.task-drawer', 计划: '.bot-details', 资料: '.bot-details' };

for (const [name, viewport] of [['desktop', { width: 1280, height: 720 }], ['phone', { width: 375, height: 812 }]]) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(base);
  await page.waitForSelector('.chat-header');
  await page.waitForTimeout(300);
  const clip = { x: 0, y: 0, width: viewport.width, height: 120 };
  await page.screenshot({ path: join(outDir, `header-${label}-${name}-${stamp}.png`), clip });
  const run = { name, viewport, errors, entries: [] };
  if (label !== 'before') {
    for (const entry of Object.keys(PANELS)) {
      await page.locator('.header-entries button', { hasText: entry }).click();
      await page.waitForSelector(PANELS[entry]);
      const pressed = await page.locator('.header-entries button[aria-pressed="true"]').allInnerTexts();
      const tab = entry === '资料' ? await page.locator('.bot-details nav button[aria-pressed="true"]').innerText() : '';
      run.entries.push({ entry, pressed, tab });
      if (entry === '计划') await page.screenshot({ path: join(outDir, `header-plans-open-${name}-${stamp}.png`) });
      // Pressing the open entry again closes its panel.
      if (name === 'phone') {
        const close = page.locator('.bot-details [aria-label="关闭详情"], .drawer-close').first();
        if (await close.count()) await close.click();
      } else {
        await page.locator('.header-entries button', { hasText: entry }).click();
        run.entries.at(-1).closedAgain = (await page.locator(PANELS[entry]).count()) === 0;
      }
    }
    run.hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    run.minFont = await page.evaluate(() =>
      Math.min(...[...document.querySelectorAll('.chat-header *')].map(el => parseFloat(getComputedStyle(el).fontSize)).filter(Boolean)));
  }
  report.runs.push(run);
  await ctx.close();
}
await browser.close();
if (label !== 'before') writeFileSync(join(outDir, `header-entries-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
