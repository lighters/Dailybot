import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-10 plan results inbox, against an isolated host whose scheduler has already run two plans on two assistants:
// the inbox lists both, opening an unread one goes to that reply and clears its unread mark, on desktop and phone.
// Usage: node e2e-inbox.mjs <out dir>
const [outDir] = process.argv.slice(2);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261020';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, runs: [] };
const unread = async page => (await (await page.request.get(`${base}/api/inbox`)).json()).items.filter(i => i.unread).length;

for (const [name, viewport] of [['desktop', { width: 1280, height: 720 }], ['phone', { width: 375, height: 812 }]]) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(base);
  await page.waitForSelector('.chat-header');
  await page.locator('.header-entries button', { hasText: '成果' }).click();
  await page.locator('.drawer-tabs button', { hasText: '计划结果' }).click();
  await page.waitForSelector('.inbox-entry');
  const before = await page.locator('.inbox-entry').allInnerTexts();
  const unreadBefore = await unread(page);
  await page.screenshot({ path: join(outDir, `inbox-${name}-${stamp}.png`) });
  const hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  // Open the newest unread run: the drawer closes and the chat scrolls to that reply.
  // Loading the app opens Daily's chat, which already marks Daily's run read; the other run stays unread.
  const unreadEntries = page.locator('.inbox-entry.unread');
  const target = (await unreadEntries.count()) ? unreadEntries.first() : page.locator('.inbox-entry').last();
  const label = await target.locator('strong').innerText();
  await target.click();
  await page.waitForTimeout(800);
  const header = await page.locator('.bot-heading strong').innerText();
  const unreadAfter = await unread(page);
  report.runs.push({ name, viewport, errors, before, unreadBefore, opened: label, header, unreadAfter, hScroll });
  await ctx.close();
}
await browser.close();
writeFileSync(join(outDir, `inbox-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
