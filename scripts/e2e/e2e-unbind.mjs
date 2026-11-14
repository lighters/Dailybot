import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
mkdirSync(out, { recursive: true });
const executablePath = process.env.DAILYBOT_E2E_CHROME || undefined;
const results = { errors: [] };

let browser;
try {
  browser = await chromium.launch({ executablePath });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const d = await ctx.newPage();
  d.on('pageerror', (error) => results.errors.push(error.message));
  await d.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await d.goto(base);
  await d.waitForSelector('.bot-item');
  await d.click('.bot-item[aria-label^="打开 会议助手"]');
  await d.locator('.bot-heading', { hasText: '会议助手' }).waitFor();
  await d.locator('.rail-results').click();
  await d.locator('.results-panel[aria-label="已保存成果"]').waitFor();
  await d.waitForFunction(() => !document.querySelector('.results-search')?.disabled);
  const candidates = d.locator('details.results-candidates');
  await candidates.waitFor();
  if (!await candidates.evaluate((el) => el.open)) await candidates.locator('summary').click();
  const entry = candidates.locator('.result-entry').filter({ hasText: '项目晨报' });
  await entry.getByRole('button', { name: '历史与管理', exact: true }).click();
  await d.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
  const scheduleBtn = d.getByRole('button', { name: '按此方式定时做', exact: true });
  await scheduleBtn.waitFor();
  await scheduleBtn.click();
  await d.waitForSelector('.routine-source-choice');
  await d.click('.details-form button.details-primary');
  await d.waitForSelector('.routine-source');
  results.bound = await d.$eval('.routine-source', (e) => e.textContent);
  await d.click('.panel-row:has(.routine-source) .panel-row-main');
  await d.waitForSelector('.routine-source-release');
  await d.$eval('.routine-source-release', (e) => e.scrollIntoView({ block: 'center' }));
  await d.waitForTimeout(200);
  await d.screenshot({ path: `${out}/routine-unbind-form-desktop-20261018.png` });
  await d.click('.routine-source-release');
  await d.waitForSelector('.routine-source-choice', { state: 'detached' });
  results.choiceGoneBeforeSave = (await d.$('.routine-source-choice')) === null;
  await d.click('.details-form button.details-primary');
  await d.waitForFunction(() => !document.querySelector('.details-form'));
  await d.waitForSelector('.routine-source', { state: 'detached' });
  results.entryAfter = await d.$$eval('.routine-source', (els) => els.length);
  const detailsRes = await fetch(`${base}/api/bots/${seed.meeting}/details`);
  assert.equal(detailsRes.status, 200);
  const details = await detailsRes.json();
  results.routine = { source: details.routines[0].source ?? null, revision: details.routines[0].revision };
  await d.screenshot({ path: `${out}/routine-unbind-entry-desktop-20261018.png` });

  assert.match(results.bound, /基于成果/, 'Routine initially bound to source result');
  assert.equal(results.choiceGoneBeforeSave, true, 'Unbinding removes source choice fieldset before saving');
  assert.equal(results.entryAfter, 0, 'Saved routine entry no longer displays source binding');
  assert.equal(results.routine.source, null, 'Persisted routine source cleared in backend');
  assert.equal(results.routine.revision, 2, 'Routine revision incremented after unbind');
  assert.deepEqual(results.errors, [], 'No pageerror exceptions');
} finally {
  writeFileSync(`${out}/routine-unbind-e2e-20261018.json`, JSON.stringify(results, null, 2));
  await browser?.close();
}
console.log(JSON.stringify(results));
