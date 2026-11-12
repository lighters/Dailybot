import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Presence (direction C step 2) against slow-host.mts: two requests in a row (both run, the host allows two at once).
// The header avatar and the rail avatar wear the running ring, hovering the identity tells the step, each task's own row
// in the chat has its stop button, stopping one removes only its row, and with reduced motion the ring stays still.
// Usage: node e2e-presence.mjs <out dir>
const [outDir] = process.argv.slice(2);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261021';
const TASK_WAIT_MS = 15000;
const TASK_POLL_MS = 50;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, runs: [] };
const widths = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1080 }],
  ['phone', { width: 375, height: 812 }],
];
const ring = el => {
  const after = getComputedStyle(el, '::after');
  return { animation: after.animationName, border: after.borderTopColor, style: after.borderTopStyle };
};

async function sendTwo(page, label) {
  await page.locator('.bot-item[aria-current="page"]').waitFor({ state: 'attached' });
  const input = page.getByRole('textbox', { name: '交代任务' });
  const taskIds = [];
  for (const text of [`根据今天的项目更新生成晨报（${label} 一）`, `整理周会纪要（${label} 二）`]) {
    await input.fill(text);
    const received = page.waitForResponse(response => response.request().method() === 'POST'
      && /^\/api\/bots\/[^/]+\/messages$/u.test(new URL(response.url()).pathname));
    await page.keyboard.press('Enter');
    const response = await received;
    assert.equal(response.status(), 202, 'Each UI send must actually admit a task');
    const task = await response.json();
    assert.equal(task.prompt, text);
    taskIds.push(task.taskId);
    await page.waitForFunction(() => !document.querySelector('#chat-composer')?.disabled);
  }
  await page.waitForFunction(() => document.querySelectorAll('.running-task-head').length === 2);
  await page.waitForSelector('.bot-heading .avatar.running');
  return taskIds;
}

async function taskRecord(taskId) {
  const response = await fetch(`${base}/api/tasks/${taskId}`);
  assert(response.ok, `Task readback: HTTP ${response.status}`);
  return response.json();
}

async function stopTask(page, taskId, row) {
  const before = await page.locator('.running-task-head').count();
  const received = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/tasks/${taskId}/cancel`);
  await row.getByRole('button', { name: '停止这项任务' }).click();
  assert.equal((await received).status(), 200, 'The selected task cancellation must be acknowledged');
  const deadline = Date.now() + TASK_WAIT_MS;
  let task;
  do {
    task = await taskRecord(taskId);
    if (task.status === 'cancelled' && !task.cancellationPending) break;
    assert(!['succeeded', 'failed'].includes(task.status), 'The selected task must stop before ordinary completion');
    await new Promise(resolve => setTimeout(resolve, TASK_POLL_MS));
  } while (Date.now() < deadline);
  assert.equal(task.status, 'cancelled');
  assert.equal(Boolean(task.cancellationPending), false);
  // A cancellation may be persisted before its read projection removes the row; never click that disabled row again.
  await page.waitForFunction(count => document.querySelectorAll('.running-task-head').length === count, before - 1);
  return { taskId, status: task.status, cancellationPending: Boolean(task.cancellationPending) };
}

async function stopAll(page, taskIds) {
  const cancelled = [];
  for (const taskId of taskIds) {
    const task = await taskRecord(taskId);
    if (task.status === 'cancelled' && !task.cancellationPending) continue;
    cancelled.push(await stopTask(page, taskId, page.locator('.running-task-head').first()));
  }
  await page.waitForSelector('.bot-heading .avatar.running', { state: 'detached' });
  assert.equal(await page.locator('.running-task-head').count(), 0);
  return cancelled;
}

for (const [name, viewport] of widths) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(base);
  if (name !== 'phone') await page.getByRole('button', { name: '展开助手列表', exact: true }).click();
  const taskIds = await sendTwo(page, name);
  const phone = name === 'phone';
  // The rail is a drawer on phones: open it to see the avatar, then close it again.
  if (phone) {
    await page.getByRole('button', { name: '打开 Bot 列表' }).click();
    await page.waitForFunction(() => Math.abs(document.querySelector('.sidebar').getBoundingClientRect().left) < 1);
  }
  const railRing = await page.locator('.bot-item[aria-current="page"] .avatar').evaluate(ring);
  const railName = await page.locator('.bot-item[aria-current="page"]').getAttribute('aria-label');
  const roster = page.locator('.bot-item[aria-current="page"]');
  const rosterAction = await roster.locator('.bot-item-status').innerText();
  assert(rosterAction.startsWith('正在'), 'Expanded roster shows the current action');
  assert(railName.includes(rosterAction), 'Accessible name and visible action agree');
  assert(railName.includes('主助手'), 'Accessible name includes identity');
  assert.equal(await roster.locator('.bot-status.failed').count(), 0, 'Current work takes priority over history');
  await page.screenshot({ path: join(outDir, `presence-roster-${name}-${stamp}.png`) });
  if (phone) {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.sidebar')?.classList.contains('open'));
  }
  const headerRing = await page.locator('.bot-heading .avatar').evaluate(ring);
  const status = await page.locator('.chat-header [role="status"]').textContent();
  const rows = await page.locator('.running-task-head').allInnerTexts();
  const stops = await page.locator('.running-task-head').getByRole('button', { name: '停止这项任务' }).count();
  assert.equal(rows.length, 2);
  assert.equal(stops, 2);
  assert.equal(headerRing.style, 'solid');
  assert.equal(railRing.style, 'solid');
  await page.screenshot({ path: join(outDir, `presence-${name}-${stamp}.png`) });
  let hover;
  if (!phone) {
    await page.hover('.bot-heading');
    await page.waitForSelector('.presence-tip');
    hover = await page.locator('.presence-tip').innerText();
    await page.screenshot({ path: join(outDir, `presence-hover-${name}-${stamp}.png`) });
    await page.mouse.move(0, 0);
  }
  // Stop the second one: only its row goes, the ring stays for the first.
  const stoppedSecond = await stopTask(page, taskIds[1], page.locator('.running-task-head').last());
  const firstAfter = await taskRecord(taskIds[0]);
  assert(['queued', 'running'].includes(firstAfter.status), 'Stopping the second task must leave the first active');
  assert.equal(Boolean(firstAfter.cancellationPending), false);
  const after = await page.locator('.running-task-head').allInnerTexts();
  const stillRinging = await page.locator('.bot-heading .avatar.running').count();
  assert.equal(stillRinging, 1, 'The first task keeps its running ring');
  const hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const band = await page.locator('.status-band').count();
  assert.equal(hScroll, 0, 'Working roster has no page overflow');
  assert.deepEqual(errors, [], 'No page errors');
  report.runs.push({
    name, viewport, errors, headerRing, railRing, railName, rosterAction, status, rows, stops, hover, after, stillRinging, band, hScroll,
    taskIds, stoppedSecond, firstAfter: { taskId: firstAfter.taskId, status: firstAfter.status },
  });
  report.runs.at(-1).cleanup = await stopAll(page, taskIds);
  await ctx.close();
}

// Reduced motion: the ring is still there, solid, and does not animate.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(base);
  const taskIds = await sendTwo(page, 'reduced');
  const headerRing = await page.locator('.bot-heading .avatar').evaluate(ring);
  assert.equal(headerRing.animation, 'none');
  assert.equal(headerRing.style, 'solid');
  await page.screenshot({ path: join(outDir, `presence-reduced-motion-${stamp}.png`) });
  report.reducedMotion = { headerRing, taskIds };
  report.reducedMotion.cleanup = await stopAll(page, taskIds);
  await ctx.close();
}
await browser.close();
writeFileSync(join(outDir, `presence-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
