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
await d.click('.bot-item[aria-label^="打开 会议助手"]');
await d.waitForSelector('.deliverable-card');
await d.click('.deliverable-card [aria-haspopup="menu"]');
await d.click('.deliverable-card [role="menuitem"]:has-text("按此方式定时做")');
await d.waitForSelector('.routine-source-choice');
results.form = {
  legend: await d.$eval('.routine-source-choice legend', (e) => e.textContent),
  options: await d.$$eval('.routine-source-choice label', (els) => els.map((e) => e.textContent.trim())),
  name: await d.$eval('.details-form input[maxlength="60"]', (e) => e.value),
  prompt: await d.$eval('.details-form textarea', (e) => e.value),
};
await d.$eval('.routine-source-choice', (e) => e.scrollIntoView({ block: 'center' }));
await d.waitForTimeout(300);
await d.screenshot({ path: `${out}/routine-source-form-desktop-20261018.png` });
// One-off run one minute from now, Shanghai time, with the frozen snapshot.
await d.selectOption('.details-form select', 'once');
const at = new Date(Date.now() + 90_000);
const sh = new Date(at.getTime() + 8 * 3600_000).toISOString().slice(0, 16);
await d.fill('.details-form input[type="datetime-local"]', sh);
await d.click('.details-form button.details-primary');
await d.waitForSelector('.routine-source');
results.entry = await d.$eval('.routine-source', (e) => e.textContent);
// Change the material after the plan was saved: a frozen plan must not see this.
const details = await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json();
const note = details.library[0];
const patched = await fetch(`${base}/api/bots/${seed.meeting}/library/${note.id}`, {
  method: 'PATCH',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    expectedRevision: note.revision ?? 1,
    patch: { title: note.title, content: '修订后的记录：导出按钮已修复。' },
  }),
});
results.libraryPatched = patched.status;
for (let i = 0; i < 6; i++) {
  await fetch(`${base}/api/bots/${seed.meeting}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: `无关消息 ${i}：请忽略`, requestId: `e2e-noise-${i}-${Date.now()}` }),
  });
}
results.routine =
  details.routines.find((r) => r.source) ??
  (await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()).routines.find((r) => r.source);
// Wait for the scheduled execution.
let run;
for (let i = 0; i < 150; i++) {
  const chat = await (await fetch(`${base}/api/bots/${seed.meeting}/chat`)).json();
  run = chat.tasks.find((t) => t.origin === 'routine' && ['succeeded', 'failed'].includes(t.status));
  if (run) break;
  await d.waitForTimeout(1000);
}
// /chat lists tasks without model-only contexts and note text (presentChatTask); the task itself has them.
const runFull = run ? await (await fetch(`${base}/api/tasks/${run.taskId}`)).json() : undefined;
results.run = run
  ? {
      status: run.status,
      history: runFull.history,
      sourceContext: runFull.sourceContext,
      libraryContext: runFull.libraryContext?.map((n) => ({ title: n.title, revision: n.revision, content: n.content })),
      summarySnapshot: runFull.summarySnapshot ?? null,
      response: run.response,
    }
  : 'not executed within 150 s';
await d.waitForTimeout(800);
await d.click('.bot-item[aria-label^="打开 Daily"]');
await d.click('.bot-item[aria-label^="打开 会议助手"]');
await d.waitForTimeout(800);
await d.screenshot({ path: `${out}/routine-source-run-desktop-20261018.png` });
const m = await page({ width: 375, height: 812 });
await m.goto(base);
await m.waitForSelector('.bot-item');
await m.click('.mobile-menu');
await m.click('.bot-item[aria-label^="打开 会议助手"]');
await m.waitForSelector('.deliverable-card');
await m.click('.deliverable-card [aria-haspopup="menu"]');
await m.click('.deliverable-card [role="menuitem"]:has-text("按此方式定时做")');
await m.waitForSelector('.routine-source-choice');
await m.screenshot({ path: `${out}/routine-source-form-mobile-20261018.png` });
results.mobile = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth) };
writeFileSync(`${out}/routine-source-e2e-20261018.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
