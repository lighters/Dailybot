import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync, writeFileSync } from 'node:fs';

// R4-07 方向 B（分支方案）：左栏“待处理”。参数：seed-pending.mts 的输出 JSON、输出目录；宿主取 DAILYBOT_E2E_BASE。
const seeded = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = { widths: {} };
const failures = [];
const expect = (ok, what) => { if (!ok) failures.push(what); };
for (const [width, height] of [[1280, 800], [1920, 1080], [375, 812]]) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', error => failures.push(`${width}: ${error.message}`));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.waitForSelector('#chat-composer');
  if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
  const entry = page.locator('.rail-pending');
  const label = await entry.getAttribute('aria-label');
  expect(label === '待处理，2 件', `${width}: 入口应写 2 件，实际 ${label}`);
  await entry.click();
  await page.waitForSelector('.pending-panel');
  await page.waitForTimeout(300);
  const rows = await page.locator('.pending-panel .result-open').allTextContents();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  results.widths[width] = { label, rows, overflow };
  expect(rows.length === 2, `${width}: 应列出两张卡`);
  expect(!overflow, `${width}: 不应横向滚动`);
  await page.screenshot({ path: `${out}/pending-panel-${width}.png` });
  if (width === 1280) {
    await page.locator('.pending-panel .result-open', { hasText: '交给「研究助手」' }).click();
    await page.waitForSelector('.proposal-card');
    results.openedCard = await page.locator('.proposal-card').first().textContent();
    expect(results.openedCard.includes('研究助手'), '点一项应打开那张卡所在的聊天');
    // 2026-10-25: screen-reader text positioned outside the chat's scroller made the shell taller than the window, so
    // opening a card scrolled the whole app. Every absolute element in the chat must be laid out inside it.
    results.escapedFromChat = await page.evaluate(() => {
      const chat = document.querySelector('.messages');
      return [...chat.querySelectorAll('*')]
        .filter(element => element.getClientRects().length && getComputedStyle(element).position === 'absolute')
        .filter(element => !element.offsetParent || !chat.contains(element.offsetParent) && element.offsetParent !== chat)
        .length;
    });
    expect(results.escapedFromChat === 0, `聊天里有 ${results.escapedFromChat} 个绝对定位元素排在滚动区外面`);
    await page.screenshot({ path: `${out}/pending-opened-1280.png` });
  }
  await ctx.close();
}
await browser.close();
results.failures = failures;
writeFileSync(`${out}/pending-e2e.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
