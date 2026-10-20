import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Usage: node scripts/e2e/e2e-notifications.mjs <origin> <botId> <outputPrefix>
// Captures what a reader sees about plan-result notifications: Settings → 通知, the sidebar unread mark and the
// plan card's last delivery. The main assistant stays selected so the other Bot's result is not marked seen.
const [origin, botId, prefix] = process.argv.slice(2);
if (!origin || !botId || !prefix) throw new Error('需要 origin、botId 与输出前缀');
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });
const page = await context.newPage();
const summary = {};

await page.goto(`${origin}/?shell=desktop#settings/notifications`);
await page.getByRole('heading', { name: '最近通知' }).waitFor();
await page.waitForTimeout(300);
await page.screenshot({ path: `${prefix}-settings.png` });
summary.settings = await page.locator('.settings-pane').innerText();
await page.getByRole('button', { name: '关闭设置' }).click();

const row = page.locator(`.bot-item[aria-label*="下班助手"]`);
summary.sidebarLabel = await row.getAttribute('aria-label');
summary.sidebarUnreadMark = await row.locator('.bot-unread').count();
await page.screenshot({ path: `${prefix}-sidebar.png` });

// Opening that Bot marks its results seen, as clicking the notification would.
await row.click();
await page.locator('.bot-heading').click();
await page.locator('.panel-row-main').first().waitFor();
await page.waitForTimeout(500);
await page.screenshot({ path: `${prefix}-plan-card.png` });
summary.planCard = await page.locator('.panel-row-main').first().innerText();
const seen = await page.evaluate(
  async id => (await (await fetch('/api/notifications')).json()).recent.filter(r => r.botId === id),
  botId,
);
summary.afterOpening = seen.map(r => ({ id: r.id, status: r.status, reason: r.reason, seen: Boolean(r.seenAt) }));
console.log(JSON.stringify(summary, null, 2));
await browser.close();
