import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const F = new URL('../../tests/fixtures/', import.meta.url).pathname;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
async function page(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return p;
}
const d = await page({ width: 1280, height: 720 });
await d.goto(base);
await d.waitForSelector('.bot-item');
await d.click('.bot-item[aria-label^="打开 会议助手"]');
await d.waitForSelector('.library-context-line');
// 1. A PDF through 添加资料 becomes a this-message-only chip, not a note.
await d.setInputFiles('input[aria-label="选择要添加的资料文件"]', F + 'sample.pdf');
await d.waitForSelector('.attachment-chips li');
await d.waitForTimeout(200);
results.chip = await d.$eval('.attachment-chips li', (e) => e.textContent);
results.line = await d.$eval('.library-context-line', (e) => e.textContent);
const details1 = await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json();
results.libraryCountAfterAttach = details1.library.length;
await d.screenshot({ path: `${out}/attachment-chip-desktop-20261018.png` });
// 2. A reload keeps the pending attachment.
await d.reload();
await d.waitForSelector('.attachment-chips li');
results.chipAfterReload = await d.$eval('.attachment-chips li strong', (e) => e.textContent);
// 3. Send: the task snapshot marks the attachment; the chip is gone; the Library is unchanged.
await d.fill('#chat-composer', '合成检查：请结合本次附件整理。');
await d.click('.composer-bottom > button');
let run;
for (let i = 0; i < 40; i++) {
  const chat = await (await fetch(`${base}/api/bots/${seed.meeting}/chat`)).json();
  run = chat.tasks.find((t) => t.prompt.startsWith('合成检查'));
  if (run && run.status === 'succeeded') break;
  await d.waitForTimeout(500);
}
results.task = {
  status: run?.status,
  context: run?.libraryContext?.map((n) => ({ title: n.title, attachment: n.attachment ?? false })),
  snapshot: run?.librarySnapshot?.map((n) => n.title),
};
await d.waitForTimeout(500);
results.chipsAfterSend = await d.$$eval('.attachment-chips li', (els) => els.length);
results.libraryCountAfterSend = (await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()).library.length;
results.pendingAfterSend = (
  await (await fetch(`${base}/api/bots/${seed.meeting}/attachments`)).json()
).attachments.length;
await d.click('.task-library-snapshot summary');
await d.waitForTimeout(200);
results.snapshotCard = await d.$eval('.task-library-snapshot', (e) => e.textContent.slice(0, 160));
await d.screenshot({ path: `${out}/attachment-snapshot-desktop-20261018.png` });
// 4. 保存为资料 moves a chip into the Library; 移除 drops one.
await d.setInputFiles('input[aria-label="选择要添加的资料文件"]', F + 'sample.docx');
await d.waitForSelector('.attachment-chips li');
await d.click('.attachment-chips li button:has-text("保存为资料")');
await d.waitForFunction(() => document.querySelectorAll('.attachment-chips li').length === 0);
await d.waitForTimeout(300);
results.afterKeep = {
  line: await d.$eval('.library-context-line', (e) => e.textContent),
  library: (await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()).library.map((n) => n.title),
};
await d.setInputFiles('input[aria-label="选择要添加的资料文件"]', F + 'sample.pdf');
await d.waitForSelector('.attachment-chips li');
await d.click('.attachment-chips li button:has-text("移除")');
await d.waitForFunction(() => document.querySelectorAll('.attachment-chips li').length === 0);
results.afterDiscard = {
  pending: (await (await fetch(`${base}/api/bots/${seed.meeting}/attachments`)).json()).attachments.length,
};
const m = await page({ width: 375, height: 812 });
await m.goto(base);
await m.waitForSelector('.bot-item');
await m.click('.mobile-menu');
await m.click('.bot-item[aria-label^="打开 会议助手"]');
await m.waitForSelector('input[aria-label="选择要添加的资料文件"]', { state: 'attached' });
await m.setInputFiles('input[aria-label="选择要添加的资料文件"]', F + 'sample.pdf');
await m.waitForSelector('.attachment-chips li');
await m.waitForTimeout(300);
await m.screenshot({ path: `${out}/attachment-chip-mobile-20261018.png` });
results.mobile = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth) };
writeFileSync(`${out}/attachments-e2e-20261018.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
