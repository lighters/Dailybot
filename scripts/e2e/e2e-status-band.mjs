import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Status band (issue #4, direction B step 3) against slow-host.mts: two requests in a row (both run, the host allows
// two at once); the band shows both above the input with their own stop buttons, stays in view when the chat is scrolled up, and
// stopping one removes only its row. Usage: node e2e-status-band.mjs <out dir>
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
  await page.goto(base);
  const input = page.getByRole('textbox', { name: '交代任务' });
  for (const text of [`根据今天的项目更新生成晨报（${name} 一）`, `整理周会纪要（${name} 二）`]) {
    await input.fill(text);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
  }
  await page.waitForSelector('.status-band-row:not(.queued)');
  const rows = await page.locator('.status-band-row').allInnerTexts();
  await page.screenshot({ path: join(outDir, `status-band-${name}-${stamp}.png`) });
  // Scrolled to the top of the chat, the band is still in view.
  await page.locator('.messages').evaluate(el => el.scrollTo(0, 0));
  const inView = await page.locator('.status-band').evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight;
  });
  // Stop the second one: only its row goes.
  await page.locator('.status-band-row').last().getByRole('button', { name: '停止这项任务' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.status-band-row').length === 1);
  const after = await page.locator('.status-band-row').allInnerTexts();
  const hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  report.runs.push({ name, viewport, errors, rows, inView, after, hScroll });
  // Stop the running one too so the next viewport starts clean.
  await page.getByRole('button', { name: '停止这项任务' }).click();
  await page.waitForFunction(() => !document.querySelector('.status-band'));
  await ctx.close();
}
await browser.close();
writeFileSync(join(outDir, `status-band-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
