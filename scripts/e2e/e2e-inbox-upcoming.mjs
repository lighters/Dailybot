import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-10: 计划结果 lists the next runs across assistants above what already ran.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const marker = Math.random().toString(36).slice(2, 6);
const json = { 'content-type': 'application/json' };

mkdirSync(out, { recursive: true });

async function post(path, body) {
  const response = await fetch(`${base}${path}`, { method: 'POST', headers: json, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`POST ${path}: ${response.status}`);
  return response.json();
}

const firstPlan = await post(`/api/bots/${seed.meeting}/routines`, {
  name: `合成周会提醒 ${marker}`,
  prompt: '合成检查：提醒周会',
  requestId: `up-a-${marker}`,
  schedule: { kind: 'interval', intervalMinutes: 30 },
});
const secondPlan = await post(`/api/bots/${seed.research}/routines`, {
  name: `合成行业简报 ${marker}`,
  prompt: '合成检查：出简报',
  requestId: `up-b-${marker}`,
  schedule: { kind: 'interval', intervalMinutes: 90 },
});

const inboxRes = await fetch(`${base}/api/inbox`);
if (!inboxRes.ok) throw new Error(`GET /api/inbox: ${inboxRes.status}`);
const inboxData = await inboxRes.json();
const upcomingIds = inboxData.upcoming.map(u => u.routineId);

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
if (upcomingIds.indexOf(firstPlan.id) < 0 || upcomingIds.indexOf(secondPlan.id) < 0) {
  failures.push('api-upcoming-missing-plans');
} else if (upcomingIds.indexOf(firstPlan.id) > upcomingIds.indexOf(secondPlan.id)) {
  failures.push('api-upcoming-wrong-order');
}

try {
  for (const [name, width, height] of [['desktop', 1280, 720], ['wide', 1920, 1080], ['phone', 375, 812]]) {
    const ctx = await browser.newContext({ viewport: { width, height } });
    try {
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
      await page.goto(base);
      if (name === 'phone') await page.click('.mobile-menu');
      await page.click('.rail-results');
      const upcoming = page.locator('.inbox-upcoming');
      await upcoming.waitFor();
      // On a phone the assistant drawer slides away after the click; shoot once it has.
      await page.waitForTimeout(600);
      const rows = await upcoming.locator('li').allInnerTexts();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: `${out}/inbox-upcoming-${name}-20261022.png` });
      results[name] = { rows, overflow, errors };
      const ours = rows.filter(row => row.includes(marker));
      if (
        ours.length !== 2
        || !ours[0].includes('合成周会提醒')
        || !ours[1].includes('合成行业简报')
        || overflow > 0
        || errors.length
      ) {
        failures.push(name);
      }
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

writeFileSync(`${out}/inbox-upcoming-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
