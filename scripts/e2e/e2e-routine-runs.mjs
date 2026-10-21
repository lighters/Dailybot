import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-10: a plan's page lists its earlier runs; the latest stays in the 最近运行 box above.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const marker = Math.random().toString(36).slice(2, 6);
const json = { 'content-type': 'application/json' };
async function post(path, body) {
  const response = await fetch(`${base}${path}`, { method: 'POST', headers: json, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`POST ${path}: ${response.status}`);
  return response.json();
}
async function settled(taskId) {
  for (let i = 0; i < 80; i++) {
    const task = await (await fetch(`${base}/api/tasks/${taskId}`)).json();
    if (['succeeded', 'failed', 'cancelled'].includes(task.status)) return task;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('run did not settle');
}
const planName = `合成周报 ${marker}`;
const plan = await post(`/api/bots/${seed.meeting}/routines`, {
  name: planName, prompt: `合成检查：出周报（${marker}）`, requestId: `runs-${marker}`,
  schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [5], times: ['17:00'] },
});
for (const n of [1, 2, 3]) {
  const run = await post(`/api/bots/${seed.meeting}/routines/${plan.id}/run`, { requestId: `r${n}-${marker}` });
  await settled(run.taskId);
}

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
for (const [name, width] of [['desktop', 1280], ['wide', 1920], ['phone', 375]]) {
  const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  if (name === 'phone') await page.click('.mobile-menu');
  await page.click('.bot-item[aria-label^="打开 会议助手"]');
  await page.click('.bot-heading');
  await page.click(`.panel-row-main:has-text("${planName}")`);
  const runs = page.locator('.routine-runs');
  await runs.locator('summary').click();
  // Frame the 最近运行 box and the list together.
  await page.locator('.routine-last-run').evaluate(node => node.scrollIntoView({ block: 'start' }));
  const rows = await runs.locator('li').allInnerTexts();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/routine-runs-${name}-20261022.png` });
  results[name] = { summary: await runs.locator('summary').textContent(), rows, overflow, errors };
  if (rows.length !== 2 || overflow > 0 || errors.length) failures.push(name);
}
await browser.close();
writeFileSync(`${out}/routine-runs-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
