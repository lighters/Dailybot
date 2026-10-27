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
// R2-09 step 2: the draft card shows the whole draft; nothing is in the Library until 保存到资料.
const d = await page({ width: 1280, height: 720 });
await d.goto(base);
await d.waitForSelector('.proposal-card:has-text("资料草稿")');
await d.$eval('.proposal-card', (e) => e.scrollIntoView({ block: 'center' }));
await d.waitForTimeout(300);
await d.screenshot({ path: `${out}/library-draft-pending-desktop-20261021.png` });
results.card = await d.$eval('.proposal-card', (e) => e.textContent);
results.previewFocusable = await d.$eval('.proposal-preview', (e) => e.tabIndex === 0);
const before = await (await fetch(`${base}/api/bots/${seed.botId}/details`)).json();
results.libraryBefore = before.library.length;
await d.click('.proposal-card button:has-text("保存到资料")');
await d.waitForSelector('.proposal-card .proposal-result');
results.result = await d.$eval('.proposal-card .proposal-result', (e) => e.textContent);
await d.screenshot({ path: `${out}/library-draft-saved-desktop-20261021.png` });
const after = await (await fetch(`${base}/api/bots/${seed.botId}/details`)).json();
results.libraryAfter = after.library.map((n) => n.title);
const m = await page({ width: 375, height: 812 });
await m.goto(base);
await m.waitForSelector('.proposal-card');
await m.$eval('.proposal-card', (e) => e.scrollIntoView({ block: 'center' }));
await m.waitForTimeout(300);
await m.screenshot({ path: `${out}/library-draft-saved-phone-20261021.png` });
results.phone = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth) };
writeFileSync(`${out}/library-draft-e2e-20261021.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
