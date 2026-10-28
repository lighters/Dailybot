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
  const input = page.getByRole('textbox', { name: '交代任务' });
  for (const text of [`根据今天的项目更新生成晨报（${label} 一）`, `整理周会纪要（${label} 二）`]) {
    await input.fill(text);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
  }
  await page.waitForSelector('.bot-heading .avatar.running');
}

async function stopAll(page) {
  while (await page.locator('.running-task-head').count() > 0) {
    await page.locator('.running-task-head').first().getByRole('button', { name: '停止这项任务' }).click();
    await page.waitForTimeout(300);
  }
  await page.waitForSelector('.bot-heading .avatar.running', { state: 'detached' });
}

for (const [name, viewport] of widths) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(base);
  if (name !== 'phone') await page.getByRole('button', { name: '展开助手列表', exact: true }).click();
  await sendTwo(page, name);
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
  await page.locator('.running-task-head').last().getByRole('button', { name: '停止这项任务' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.running-task-head').length === 1);
  const after = await page.locator('.running-task-head').allInnerTexts();
  const stillRinging = await page.locator('.bot-heading .avatar.running').count();
  const hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const band = await page.locator('.status-band').count();
  assert.equal(hScroll, 0, 'Working roster has no page overflow');
  assert.deepEqual(errors, [], 'No page errors');
  report.runs.push({
    name, viewport, errors, headerRing, railRing, railName, rosterAction, status, rows, stops, hover, after, stillRinging, band, hScroll,
  });
  await stopAll(page);
  await ctx.close();
}

// Reduced motion: the ring is still there, solid, and does not animate.
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, colorScheme: 'light', reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(base);
  await sendTwo(page, 'reduced');
  const headerRing = await page.locator('.bot-heading .avatar').evaluate(ring);
  await page.screenshot({ path: join(outDir, `presence-reduced-motion-${stamp}.png`) });
  report.reducedMotion = { headerRing };
  await stopAll(page);
  await ctx.close();
}
await browser.close();
writeFileSync(join(outDir, `presence-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
