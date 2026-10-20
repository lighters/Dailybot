import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';
const seed = JSON.parse(process.argv[2]);
const outFile = process.argv[3];
const base = 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const DUMP = `(() => [...document.body.querySelectorAll('*')]
  .filter(el => { const r = el.getBoundingClientRect(); return r.width && r.height; })
  .map(el => {
    const st = getComputedStyle(el);
    const cls = typeof el.className === 'string' ? el.className : '';
    return [el.tagName.toLowerCase(), cls, st.color, st.fontSize, st.backgroundColor, st.fontWeight, st.letterSpacing].join('|');
  }))()`;
const dumps = {};
async function page(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return p;
}
const d = await page({ width: 1280, height: 720 });
await d.goto(base);
await d.waitForSelector('.bot-item');
await d.click('.bot-item[aria-label^="打开 Daily"]');
await d.waitForSelector('.failed-task-notice');
await d.waitForTimeout(500);
dumps.daily = await d.evaluate(DUMP);
await d.click('.bot-item[aria-label^="打开 会议助手"]');
await d.waitForSelector('.deliverable-card');
await d.waitForTimeout(500);
dumps.result = await d.evaluate(DUMP);
await d.click('.details-tabs >> text=资料');
await d.waitForTimeout(300);
dumps.library = await d.evaluate(DUMP);
await d.click('.details-tabs >> text=运行设备');
await d.waitForTimeout(300);
dumps.device = await d.evaluate(DUMP);
await d.click('.details-tabs >> text=概览');
await d.waitForTimeout(300);
await d.fill('#chat-composer', '合成运行态检查：把这句话原样整理成一条待办。');
await d.click('.composer-bottom > button');
await d.waitForSelector('.working', { timeout: 5000 });
dumps.running = await d.evaluate(DUMP);
await d.waitForSelector('.working', { state: 'detached', timeout: 15000 });
await d.waitForTimeout(500);
dumps.afterRun = await d.evaluate(DUMP);
await d.click('button[title="工作记录"]');
await d.waitForTimeout(400);
dumps.tasks = await d.evaluate(DUMP);
await d.click('button[title="工作记录"]');
await d.waitForTimeout(200);
await d.click('button[aria-label="使用指南"], .sidebar-footer button:has-text("?")').catch(() => {});
await d.waitForTimeout(400);
dumps.guide = await d.evaluate(DUMP);
await d.keyboard.press('Escape');
await d.waitForTimeout(200);
await d.click('.connection-button').catch(() => {});
await d.waitForTimeout(600);
dumps.models = await d.evaluate(DUMP);
const m = await page({ width: 375, height: 812 });
await m.goto(base);
await m.waitForSelector('.failed-task-notice');
await m.waitForTimeout(500);
dumps.mobile = await m.evaluate(DUMP);
await m.click('.mobile-menu');
await m.click('.bot-item[aria-label^="打开 会议助手"]');
await m.waitForSelector('.deliverable-card');
await m.waitForTimeout(400);
dumps.mobileResult = await m.evaluate(DUMP);
await m.click('.bot-heading');
await m.waitForTimeout(500);
dumps.mobileDetails = await m.evaluate(DUMP);
writeFileSync(outFile, JSON.stringify(dumps));
console.log(
  Object.entries(dumps)
    .map(([k, v]) => `${k}:${v ? v.length : 'undefined'}`)
    .join(' '),
);
await browser.close();
