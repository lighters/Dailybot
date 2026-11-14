import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-10 plan results inbox, against an isolated host seeded with real scheduled routine runs via seed-inbox.mts:
// the inbox lists all runs as 定时, opening an unread one goes to that reply and clears its unread mark, on desktop and phone.
const seed = JSON.parse(process.argv[2]);
const outDir = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261020';

mkdirSync(outDir, { recursive: true });
const failures = [];
const report = { base, runs: [], failures };

async function readInbox(page) {
  const res = await page.request.get(`${base}/api/inbox`, { timeout: 5000 });
  if (!res.ok()) throw new Error(`GET /api/inbox: ${res.status()}`);
  return res.json();
}

async function waitForRead(page, taskId) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const inbox = await readInbox(page);
    if (inbox.items.some(item => item.taskId === taskId && !item.unread)) return inbox;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Inbox task ${taskId} was not marked read`);
}

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
try {
  for (const [name, viewport] of [['desktop', { width: 1280, height: 720 }], ['phone', { width: 375, height: 812 }]]) {
    const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
    try {
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(String(e)));
      await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
      await page.goto(base);
      await page.waitForSelector('.chat-header');
      // Daily's active chat marks its scheduled run read; wait for the persisted receipt rather than a delay.
      await waitForRead(page, seed.main.taskId);
      if (name === 'phone') await page.locator('.mobile-menu').click();
      await page.locator('.rail-results').click();
      await page.waitForSelector('.inbox-entry');

      const inboxBefore = await readInbox(page);
      const unreadBefore = inboxBefore.items.filter(i => i.unread).length;
      const before = await page.locator('.inbox-entry').allInnerTexts();
      await page.screenshot({ path: join(outDir, `inbox-${name}-${stamp}.png`) });
      const hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

      const expectedUnread = name === 'desktop' ? 2 : 1;
      if (inboxBefore.items.length < 3) failures.push(`${name}-missing-seeded-inbox-items`);
      if (unreadBefore !== expectedUnread) failures.push(`${name}-unread-before:${unreadBefore}!=${expectedUnread}`);
      if (before.some(text => !text.includes('定时') || text.includes('手动'))) failures.push(`${name}-entry-not-scheduled`);
      if (inboxBefore.items.some(i => i.manual)) failures.push(`${name}-api-marked-manual`);
      if (hScroll > 0) failures.push(`${name}-horizontal-scroll`);

      const unreadEntries = page.locator('.inbox-entry.unread');
      if ((await unreadEntries.count()) === 0) {
        failures.push(`${name}-no-unread-entry-rendered`);
      } else {
        const target = unreadEntries.first();
        const label = await target.locator('strong').innerText();
        const expectedBot = label.split('·')[0].replace(/^未读，/u, '').trim();
        const matched = Object.values(seed).find(entry => entry.botName === expectedBot);
        await target.click();
        await page.waitForSelector('.inbox-panel', { state: 'detached' });
        await page.waitForFunction(expected => document.querySelector('.bot-heading strong')?.textContent === expected, expectedBot);
        if (!matched) throw new Error(`No seeded run matches ${expectedBot}`);
        await page.waitForSelector(`#task-message-${matched.taskId}-assistant`);
        const header = await page.locator('.bot-heading strong').innerText();
        const inboxAfter = await waitForRead(page, matched.taskId);
        const unreadAfter = inboxAfter.items.filter(i => i.unread).length;
        if (header !== expectedBot) failures.push(`${name}-header-mismatch:${header}!=${expectedBot}`);
        if (unreadAfter !== unreadBefore - 1) failures.push(`${name}-unread-not-cleared:${unreadAfter}`);
        report.runs.push({ name, viewport, errors, before, unreadBefore, opened: label, header, unreadAfter, hScroll });
      }
      if (errors.length) failures.push(`${name}-pageerror:${errors.length}`);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

writeFileSync(join(outDir, `inbox-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
if (failures.length) process.exit(1);
