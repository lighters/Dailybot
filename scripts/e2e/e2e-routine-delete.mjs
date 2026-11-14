import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Deleting a plan from its row: the row's 删除 asks in the page, says the runs already made stay, Escape keeps the
// panel and gives focus back, and after 删除 the plan is gone while its run is still there. The edit page's
// 删除计划 opens the same dialog. Changes data. Usage: node e2e-routine-delete.mjs <seed JSON> <out dir>
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const scheme = process.env.DAILYBOT_E2E_COLOR_SCHEME === 'dark' ? 'dark' : 'light';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const viewports = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1080 }],
  ['phone', { width: 375, height: 812 }],
];
const json = (path, body) => fetch(`${base}${path}`, body && {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then(response => response.json());
const routines = async () => (await json(`/api/bots/${seed.meeting}/details`)).routines;

for (const [name, viewport] of viewports) {
  const planName = `合成晨报 ${name}`;
  const plan = await json(`/api/bots/${seed.meeting}/routines`, {
    name: planName, prompt: `合成检查：出今天的晨报（${name}）`, requestId: `delete-${name}-${scheme}`,
    schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], times: ['09:00'] },
  });
  const run = await json(`/api/bots/${seed.meeting}/routines/${plan.id}/run`, { requestId: `delete-run-${name}-${scheme}` });
  const context = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  if (name === 'phone') await page.click('.mobile-menu');
  await page.click('.bot-item[aria-label^="打开 会议助手"]');
  await page.click('.bot-heading');
  const removeName = `删除计划“${planName}”`;
  const row = page.locator('.panel-row').filter({ has: page.getByRole('button', { name: removeName, exact: true }) });
  const remove = row.getByRole('button', { name: removeName, exact: true });
  await remove.waitFor();
  await page.screenshot({ path: `${out}/routine-delete-row-${name}-${scheme}.png` });

  // Keyboard: focus the row's 删除, open with Enter, Escape closes only the dialog and gives focus back.
  await remove.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('alertdialog');
  await dialog.waitFor();
  const text = await dialog.textContent();
  const cancelFocused = await page.evaluate(() => document.activeElement?.textContent === '取消');
  await page.screenshot({ path: `${out}/routine-delete-dialog-${name}-${scheme}.png` });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  const panelStays = await page.locator('.side-panel').count() === 1;
  const focusBack = await remove.evaluate(el => el === document.activeElement);
  const focusRing = await remove.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none');
  await page.screenshot({ path: `${out}/routine-delete-focus-${name}-${scheme}.png` });

  // The edit page's own delete opens the same dialog.
  await row.locator('.panel-row-main').click();
  await page.getByRole('button', { name: '删除计划', exact: true }).click();
  const sameFromEdit = (await page.getByRole('alertdialog').textContent()) === text;
  await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '返回详情' }).click();

  await row.getByRole('button', { name: `删除计划“${planName}”` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '删除' }).click();
  await page.getByRole('alertdialog').waitFor({ state: 'detached' });
  await row.waitFor({ state: 'detached' });
  const gone = !(await routines()).some(r => r.id === plan.id);
  const runKept = (await json(`/api/tasks/${run.taskId}`)).taskId === run.taskId;
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/routine-delete-after-${name}-${scheme}.png` });
  await context.close();
  const ok = text.includes(`删除计划“${planName}”？`) && text.includes('已经运行过的结果会保留') && cancelFocused && panelStays
    && focusBack && focusRing && sameFromEdit && gone && runKept && overflow <= 0 && !errors.length;
  results[name] = { text, cancelFocused, panelStays, focusBack, focusRing, sameFromEdit, gone, runKept, overflow, errors };
  if (!ok) failures.push(name);
}
await browser.close();
writeFileSync(`${out}/routine-delete-e2e-${scheme}.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
