import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-10: each 计划结果 entry says when it ran, by hand or on schedule, and with how many materials.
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
async function settled(taskId) {
  for (let i = 0; i < 80; i++) {
    const res = await fetch(`${base}/api/tasks/${taskId}`);
    if (!res.ok) throw new Error(`GET /api/tasks/${taskId}: ${res.status}`);
    const task = await res.json();
    if (['succeeded', 'failed', 'cancelled'].includes(task.status)) return task;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('run did not settle');
}

const plan = await post(`/api/bots/${seed.meeting}/routines`, {
  name: `合成晨报 ${marker}`,
  prompt: `合成检查：出晨报（${marker}）`,
  requestId: `inbox-${marker}`,
  schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], times: ['09:00'] },
});
const run = await post(`/api/bots/${seed.meeting}/routines/${plan.id}/run`, { requestId: `inbox-run-${marker}` });
await settled(run.taskId);

const inboxRes = await fetch(`${base}/api/inbox`);
if (!inboxRes.ok) throw new Error(`GET /api/inbox: ${inboxRes.status}`);
const inboxData = await inboxRes.json();
const inboxItem = inboxData.items.find(item => item.taskId === run.taskId);

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
if (!inboxItem || !inboxItem.manual || inboxItem.materials !== 1) failures.push('api-inbox-detail-mismatch');

try {
  for (const [name, width] of [['desktop', 1280], ['wide', 1920], ['phone', 375]]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
      await page.goto(base);
      if (name === 'phone') await page.click('.mobile-menu');
      await page.click('.rail-results');
      const entry = page.locator('.inbox-entry', { hasText: marker });
      await entry.waitFor();
      // On a phone the assistant drawer slides away after the click; shoot once it has.
      await page.waitForTimeout(600);
      const text = await entry.innerText();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: `${out}/inbox-detail-${name}-20261022.png` });
      results[name] = { text, overflow, errors };
      if (!text.includes('手动') || !text.includes('1 篇资料') || overflow > 0 || errors.length) failures.push(name);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

writeFileSync(`${out}/inbox-detail-e2e-20261022.json`, `${JSON.stringify({ inboxItem, results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
