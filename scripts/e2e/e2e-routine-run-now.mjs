import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// 现在运行一次: from a saved plan's page, run it now; the result lands in the chat and the next run time stays.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const viewports = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1080 }],
  ['phone', { width: 375, height: 812 }],
];
async function routines() {
  return (await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json()).routines;
}
for (const [name, viewport] of viewports) {
  const planName = `合成晨报 ${name}`;
  const created = await fetch(`${base}/api/bots/${seed.meeting}/routines`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: planName, prompt: `合成检查：出今天的晨报（${name}）`, requestId: `run-now-${name}`,
      schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], times: ['09:00'] },
    }),
  });
  const plan = await created.json();
  const before = (await routines()).find(r => r.id === plan.id);
  const page = await (await browser.newContext({ viewport })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  if (name === 'phone') await page.click('.mobile-menu');
  await page.click('.bot-item[aria-label^="打开 会议助手"]');
  await page.click('.bot-heading');
  await page.click(`.panel-row-main:has-text("${planName}")`);
  const box = page.locator('.routine-last-run');
  await box.waitFor();
  const initial = await box.textContent();
  await box.locator('button:has-text("现在运行一次")').click();
  await box.locator('text=最近运行').waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/run-now-plan-${name}-20261021.png` });
  const after = (await routines()).find(r => r.id === plan.id);
  // On a phone the details panel covers the chat; close it to see the run in the chat.
  if (name === 'phone') await page.click('.side-panel [aria-label="关闭面板"]');
  // The run's name heads its message; the time beside it reads 运行于 rather than 计划执行.
  const label = page.getByText(`手动运行 · ${planName}`);
  await label.first().waitFor({ timeout: 15_000 });
  const ranAt = await page.locator('.routine-execution', { hasText: '运行于' }).count();
  await label.first().scrollIntoViewIfNeeded();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/run-now-chat-${name}-20261021.png` });
  const sameNextRun = after.nextRunAt === before.nextRunAt;
  results[name] = { initial, ranAt, sameNextRun, lastTaskId: Boolean(after.lastTaskId), overflow, errors };
  if (!ranAt || !results[name].sameNextRun || !results[name].lastTaskId || overflow > 0 || errors.length) failures.push(name);
}
await browser.close();
writeFileSync(`${out}/run-now-e2e-20261021.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
