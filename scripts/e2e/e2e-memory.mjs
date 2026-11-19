import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = { errors: [] };
async function page(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return p;
}
try {
  const d = await page({ width: 1280, height: 720 });
  await d.goto(base);
  await d.waitForSelector('.bot-item');
  await d.click('.bot-item[aria-label^="打开 会议助手"]');
  await d.click('.bot-heading');
  await d.click('.panel-link:has-text("记忆")');
  await d.locator('.memory-section').filter({ hasText: '还没有记忆' }).waitFor();
  results.emptyMemory = await d.$eval('.memory-section', (e) => e.textContent.includes('还没有记忆'));
  // 1. 记住 → proposal card; nothing saved yet.
  await d.fill('#chat-composer', '记住我的周会在周一 10 点');
  await d.click('.composer-bottom > button');
  await d.waitForSelector('.proposal-card', { timeout: 15000 });
  await d.waitForTimeout(300);
  results.card = await d.$eval('.proposal-card', (e) => e.textContent.slice(0, 80));
  results.memoriesBeforeConfirm = (
    await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()
  ).memories.length;
  await d.screenshot({ path: `${out}/memory-proposal-desktop-20261018.png` });
  // 2. Confirm → memory in details.
  await d.click('.proposal-card button:has-text("确认")');
  await d.waitForSelector('.proposal-card.status-confirmed');
  await d.waitForTimeout(400);
  results.memoriesAfterConfirm = (await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()).memories.map(
    (m) => m.content,
  );
  results.section = await d.$eval('.memory-section', (e) => e.textContent.slice(0, 120));
  await d.screenshot({ path: `${out}/memory-section-desktop-20261018.png` });
  // 3. The next task freezes the memory; the Faux reply names it; a later edit does not change the frozen copy.
  await d.fill('#chat-composer', '合成检查：帮我准备下周会议。');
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
    memoryContext: runFull?.memoryContext,
    replyMentions: run?.response?.includes('已参考 1 条记忆'),
  };
  await d.click('.memory-entry button[aria-label="编辑记忆"]');
  await d.waitForSelector('.memory-form textarea');
  await d.fill('.memory-form textarea', '我的周会改到周二 10 点');
  await d.getByRole('button', { name: '保存 · 第 2 版', exact: true }).click();
  await d.waitForTimeout(500);
  results.afterEdit = {
    details: (await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()).memories.map((m) => [
      m.content,
      m.revision,
    ]),
    frozen: (await (await fetch(`${base}/api/tasks/${run.taskId}`)).json()).memoryContext,
  };
  // 4. Dismiss path and delete.
  await d.fill('#chat-composer', '记住客户叫王总');
  await d.click('.composer-bottom > button');
  await d.waitForSelector('.proposal-card.status-pending', { timeout: 15000 });
  await d.click('.proposal-card.status-pending button:has-text("取消")');
  await d.waitForSelector('.proposal-card.status-dismissed');
  await d.waitForTimeout(300);
  results.afterDismiss = (await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()).memories.length;
  await d.click('.memory-entry button[aria-label="删除记忆"]');
  await d.waitForTimeout(300);
  // One click asks again; nothing is deleted until 确认删除 (2026-10-26).
  results.afterOneClick = (await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()).memories.length;
  await d.$eval('.memory-entry', (e) => e.scrollIntoView({ block: 'center' }));
  await d.screenshot({ path: `${out}/memory-delete-confirm-desktop-20261026.png` });
  await d.click('.memory-entry button:has-text("确认删除")');
  await d.waitForTimeout(500);
  results.afterDelete = (await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()).memories.length;
  const m = await page({ width: 375, height: 812 });
  await m.goto(base);
  await m.locator('#chat-composer').waitFor();
  await m.click('.mobile-menu');
  await m.waitForSelector('.sidebar.open .bot-item');
  await m.click('.bot-item[aria-label^="打开 会议助手"]');
  await m.waitForSelector('.proposal-card');
  await m.$eval('.proposal-card', (e) => e.scrollIntoView({ block: 'center' }));
  await m.waitForTimeout(300);
  await m.screenshot({ path: `${out}/memory-proposal-mobile-20261018.png` });
  results.mobile = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth) };
  assert.equal(results.emptyMemory, true);
  assert.equal(results.memoriesBeforeConfirm, 0);
  assert.deepEqual(results.memoriesAfterConfirm, ['我的周会在周一 10 点']);
  assert.equal(results.task.status, 'succeeded');
  assert.equal(results.task.replyMentions, true);
  assert.equal(results.task.memoryContext.length, 1);
  assert.equal(results.task.memoryContext[0].revision, 1);
  assert.equal(results.task.memoryContext[0].content, '我的周会在周一 10 点');
  assert.deepEqual(results.afterEdit.details, [['我的周会改到周二 10 点', 2]]);
  assert.deepEqual(results.afterEdit.frozen, results.task.memoryContext);
  assert.equal(results.afterDismiss, 1);
  assert.equal(results.afterOneClick, results.afterDismiss);
  assert.equal(results.afterDelete, results.afterDismiss - 1);
  assert.equal(results.mobile.horizontalScroll, false);
} catch (error) {
  results.errors.push(error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
  writeFileSync(`${out}/memory-e2e-20261018.json`, JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results, null, 1));
process.exitCode = results.errors.length ? 1 : 0;
