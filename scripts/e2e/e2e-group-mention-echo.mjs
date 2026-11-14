import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync, writeFileSync } from 'node:fs';

// #28 决定 4（分支方案）：发送前回显点名顺序。参数：种子 JSON、输出目录。宿主取 DAILYBOT_E2E_BASE（默认 4391）。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const GROUP_ITEM = '.group-item[aria-label^="打开群聊 点名验收组"]';
mkdirSync(out, { recursive: true });
await fetch(`${base}/api/groups`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ requestId: `e2e-echo-${Date.now()}`, name: '点名验收组', memberBotIds: [seed.meeting, seed.research] }),
});
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = { widths: {} };
const failures = [];
for (const [width, height] of [[1280, 800], [1920, 1080], [375, 812]]) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', error => failures.push(`${width}: ${error.message}`));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.locator('.chat-header').waitFor();
  if (width === 375) await page.locator('.mobile-menu').click();
  await page.click(GROUP_ITEM);
  await page.waitForSelector('.sidebar.open', { state: 'detached' });
  await page.waitForTimeout(300);
  await page.click('#chat-composer');
  await page.keyboard.type('@研');
  await page.keyboard.press('Enter');
  const single = await page.locator('.composer-hint', { hasText: '发出后按这个顺序回复' }).count();
  await page.keyboard.type('先核对，然后 @会');
  await page.keyboard.press('Enter');
  await page.keyboard.type('整理');
  const hint = page.locator('.composer-hint', { hasText: '发出后按这个顺序回复' });
  await hint.waitFor();
  const text = await hint.textContent();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  results.widths[width] = { singleShowsHint: single > 0, text, overflow };
  if (single > 0) failures.push(`${width}: 只点一位时不应显示顺序`);
  if (text !== '发出后按这个顺序回复：研究助手 → 会议助手') failures.push(`${width}: 顺序文字不对：${text}`);
  if (overflow) failures.push(`${width}: 横向滚动`);
  await page.screenshot({ path: `${out}/group-mention-echo-${width}.png` });
  await page.evaluate(() => localStorage.clear());
  await ctx.close();
}
await browser.close();
results.failures = failures;
writeFileSync(`${out}/group-mention-echo-e2e.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
