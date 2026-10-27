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
// Three notes on the research Bot through the API.
for (const i of [1, 2, 3]) {
  await fetch(`${base}/api/bots/${seed.research}/library`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: `合成资料 ${i}`, content: `第 ${i} 篇的内容`, requestId: `sel-${i}` }),
  });
}
const d = await page({ width: 1280, height: 720 });
await d.goto(base);
await d.waitForSelector('.bot-item');
await d.click('.bot-item[aria-label^="打开 研究助手"]');
await d.waitForSelector('.library-context-line');
await d.waitForFunction(() => /附带 3 篇/.test(document.querySelector('.library-context-line')?.textContent ?? ''));
results.before = await d.$eval('.library-context-line', (e) => e.textContent);
await d.click('.library-context-adjust');
await d.waitForSelector('.library-chooser');
results.chooser = {
  heading: await d.$eval('.library-chooser-heading', (e) => e.textContent),
  rows: await d.$$eval('.library-chooser li', (els) => els.map((e) => e.textContent)),
};
await d.screenshot({ path: `${out}/library-chooser-desktop-20261018.png` });
// Uncheck 合成资料 2, then send.
await d.click('.library-chooser li:has-text("合成资料 2") input');
await d.waitForTimeout(100);
results.afterUncheck = await d.$eval('.library-context-line', (e) => e.textContent);
await d.click('.library-chooser-heading button');
await d.fill('#chat-composer', '合成检查：只用两篇资料。');
await d.click('.composer-bottom > button');
let run;
for (let i = 0; i < 40; i++) {
  const chat = await (await fetch(`${base}/api/bots/${seed.research}/chat`)).json();
  run = chat.tasks.find((t) => t.prompt.startsWith('合成检查'));
  if (run && run.status === 'succeeded') break;
  await d.waitForTimeout(500);
}
results.task = {
  status: run?.status,
  context: run?.libraryContext?.map((n) => n.title),
  snapshot: run?.librarySnapshot?.map((n) => n.title),
};
await d.waitForTimeout(300);
results.afterSend = await d.$eval('.library-context-line', (e) => e.textContent);
// None at all.
await d.click('.library-context-adjust');
await d.waitForSelector('.library-chooser');
for (const n of [1, 2, 3]) {
  const box = await d.$(`.library-chooser li:has-text("合成资料 ${n}") input`);
  if (await box.isChecked()) await box.click();
}
await d.waitForTimeout(100);
results.none = await d.$eval('.library-context-line', (e) => e.textContent);
await d.screenshot({ path: `${out}/library-chooser-none-desktop-20261018.png` });
const m = await page({ width: 375, height: 812 });
await m.goto(base);
await m.waitForSelector('.bot-item');
await m.click('.mobile-menu');
await m.click('.bot-item[aria-label^="打开 研究助手"]');
await m.waitForSelector('.library-context-adjust');
await m.click('.library-context-adjust');
await m.waitForSelector('.library-chooser');
await m.waitForTimeout(300);
await m.screenshot({ path: `${out}/library-chooser-mobile-20261018.png` });
results.mobile = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth) };
writeFileSync(`${out}/library-selection-e2e-20261018.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
