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
const d = await page({ width: 1280, height: 720 });
await d.goto(base);
await d.waitForSelector('.bot-item');
// 1. Backfilled result from the seed: the results panel lists it across Bots.
await d.click('.rail-results');
await d.waitForSelector('.results-panel');
results.panel = await d.$$eval('.result-entry', (els) => els.map((e) => e.textContent));
await d.screenshot({ path: `${out}/results-panel-desktop-20261018.png` });
// 2. Opening it switches to the Bot and scrolls to the message.
// The seeded result is an automatic candidate; since #26 candidates sit in a closed 候选 section under 已保存.
await d.waitForSelector('.results-candidates');
await d.$eval('.results-candidates', (e) => { e.open = true; });
await d.click('.result-entry:has-text("项目晨报")');
await d.waitForSelector('.deliverable-card');
await d.waitForTimeout(600);
results.openedBot = await d.$eval('.bot-heading strong', (e) => e.textContent);
results.focused = await d.evaluate(() => document.activeElement?.id ?? '');
// 3. 继续修改 → chip → send → the new reply is version 2.
await d.click('.deliverable-card button:has-text("继续修改")');
await d.waitForSelector('.revision-chip');
// The next step is to say what to change, so the keyboard lands in the composer.
await d.waitForTimeout(200);
results.reviseFocus = await d.evaluate(() => document.activeElement?.id ?? '');
if (results.reviseFocus !== 'chat-composer') {
  console.error(`继续修改 left focus on "${results.reviseFocus}", not the composer`);
  process.exitCode = 1;
}
results.chip = await d.$eval('.revision-chip', (e) => e.textContent);
await d.fill('#chat-composer', '合成检查：把导出按钮期限改为 10 月 23 日，其余保持上一版，输出完整晨报。');
await d.click('.composer-bottom > button');
let run;
for (let i = 0; i < 40; i++) {
  const chat = await (await fetch(`${base}/api/bots/${seed.meeting}/chat`)).json();
  run = chat.tasks.find((t) => t.prompt.startsWith('合成检查'));
  if (run && run.status === 'succeeded') break;
  await d.waitForTimeout(500);
}
// /chat lists tasks without model-only contexts and note text (presentChatTask); the task itself has them.
const runFull = run ? await (await fetch(`${base}/api/tasks/${run.taskId}`)).json() : undefined;
results.task = {
  status: run?.status,
  revisionOf: run?.revisionOf,
  sourceTask: runFull?.sourceContext?.taskId,
  materials: runFull?.sourceContext?.materials,
};
const list = (await (await fetch(`${base}/api/deliverables`)).json()).deliverables;
results.versions = list
  .filter((d) => d.botId === seed.meeting)
  .map((d) => ({ title: d.title, version: d.version, previous: Boolean(d.previousId) }));
await d.waitForTimeout(600);
results.chipAfterSend = (await d.$('.revision-chip')) === null;
results.cardsWithVersion = await d.$$eval('.deliverable-status', (els) =>
  els.map((e) => e.textContent).filter((text) => text.includes('版')));
await d.screenshot({ path: `${out}/results-revision-desktop-20261018.png` });
// 4. Search in the panel.
await d.click('.rail-results');
await d.waitForSelector('.results-search');
await d.fill('.results-search', '不存在的');
results.searchMiss = await d.$eval('.results-panel', (e) => e.textContent.includes('没有匹配的'));
const m = await page({ width: 375, height: 812 });
await m.goto(base);
await m.waitForSelector('.bot-item');
await m.click('.mobile-menu');
await m.click('.rail-results');
await m.waitForSelector('.results-panel');
await m.waitForTimeout(300);
await m.screenshot({ path: `${out}/results-panel-mobile-20261018.png` });
results.mobile = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth) };
writeFileSync(`${out}/results-e2e-20261018.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
