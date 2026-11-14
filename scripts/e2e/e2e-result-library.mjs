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

async function openCandidateHistory(p, titleText) {
  if (await p.locator('.mobile-menu').isVisible() && !await p.locator('.sidebar.open').count()) {
    await p.locator('.mobile-menu').click();
  }
  await p.locator('.rail-results').click();
  await p.locator('.results-panel[aria-label="已保存成果"]').waitFor();
  await p.waitForFunction(() => !document.querySelector('.results-search')?.disabled);
  const candidates = p.locator('details.results-candidates');
  await candidates.waitFor();
  if (!await candidates.evaluate((el) => el.open)) await candidates.locator('summary').click();
  const entry = candidates.locator('.result-entry').filter({ hasText: titleText });
  await entry.getByRole('button', { name: '历史与管理', exact: true }).click();
  await p.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
  await p.getByRole('button', { name: '存入资料', exact: true }).waitFor();
}

let browser;
try {
  browser = await chromium.launch({ executablePath });
  const openPage = async (viewport) => {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    p.on('pageerror', (error) => results.errors.push(error.message));
    await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    return p;
  };
  // R2-09 step 1: 存入资料 on the seeded result -> disabled 已存入资料 -> Library lists it with its source.
  const d = await openPage({ width: 1280, height: 720 });
  await d.goto(base);
  await d.waitForSelector('.bot-item');
  await openCandidateHistory(d, '项目晨报');
  await d.screenshot({ path: `${out}/result-library-before-desktop-20261021.png` });
  const saveLib = d.getByRole('button', { name: '存入资料', exact: true });
  const savedResponse = d.waitForResponse((res) =>
    res.url() === `${base}/api/bots/${seed.meeting}/library/from-result` && res.request().method() === 'POST',
  );
  await saveLib.click();
  assert.equal((await savedResponse).status(), 201, 'Saving result to library returned HTTP 201');
  const savedBtn = d.getByRole('button', { name: '已存入资料', exact: true });
  await savedBtn.waitFor();
  assert.equal(await savedBtn.isDisabled(), true, '已存入资料 button must be disabled after saving');
  results.cardActions = await d.$eval('.task-artifact-actions', (e) => e.textContent);
  await d.screenshot({ path: `${out}/result-library-saved-desktop-20261021.png` });
  // Keyboard Tab skips the disabled 已存入资料 button and lands on 按此方式定时做.
  await d.getByRole('button', { name: '保存为成果', exact: true }).focus();
  await d.keyboard.press('Tab');
  results.afterDisabledTab = await d.evaluate(() => document.activeElement?.textContent);
  const stepsOverDisabled = results.afterDisabledTab === '按此方式定时做';

  await d.click('.bot-item[aria-label^="打开 会议助手"]');
  await d.locator('.bot-heading', { hasText: '会议助手' }).waitFor();
  await d.click('.bot-heading');
  await d.click('.panel-group-heading:has(h3:has-text("资料")) .panel-more');
  await d.waitForSelector('.library-row:has-text("项目晨报")');
  results.row = await d.$eval('.library-row:has-text("项目晨报")', (e) => e.textContent);
  await d.click('.library-row:has-text("项目晨报")');
  await d.waitForSelector('.details-note-content');
  results.noteStart = await d.$eval('.details-note-content', (e) => e.textContent.slice(0, 20));
  await d.screenshot({ path: `${out}/result-library-note-desktop-20261021.png` });
  const detailsRes = await fetch(`${base}/api/bots/${seed.meeting}/details`);
  assert.equal(detailsRes.status, 200);
  const details = await detailsRes.json();
  results.saved = details.library
    .filter((n) => n.fromResult)
    .map((n) => ({ title: n.title, fileName: n.fileName, fromResult: n.fromResult }));

  // Phone: file input stays hidden before panels open, library line updates, action row wraps without horizontal scroll.
  const m = await openPage({ width: 375, height: 812 });
  await m.goto(base);
  await m.locator('.mobile-menu').waitFor();
  const fileInputWidth = await m.$eval('.library-file-input', (e) => e.getBoundingClientRect().width);
  await m.click('.mobile-menu');
  await m.click('.bot-item[aria-label^="打开 会议助手"]');
  await m.locator('.library-context-line', { hasText: '项目晨报' }).waitFor();
  await openCandidateHistory(m, '项目晨报');
  await m.waitForTimeout(300);
  await m.screenshot({ path: `${out}/result-library-saved-phone-20261021.png` });
  const actionBtn = m.locator('.task-artifact-actions button').first();
  results.phone = {
    horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    actionFont: await actionBtn.evaluate((e) => getComputedStyle(e).fontSize),
    fileInputWidth,
  };

  assert(stepsOverDisabled, `Expected Tab to skip disabled 已存入资料, got ${results.afterDisabledTab}`);
  assert.match(results.row, /来自成果/, 'Library row shows 来自成果 source label');
  assert(results.noteStart.length > 0, 'Library note content rendered');
  assert(results.saved.some((n) => n.fromResult?.taskId === seed.tasks.work), 'Library entry retains fromResult provenance');
  assert.equal(results.phone.horizontalScroll, false, 'No horizontal scroll on phone');
  assert(results.phone.fileInputWidth <= 2, `Hidden file input width must be <=2px, got ${results.phone.fileInputWidth}`);
  assert(parseFloat(results.phone.actionFont) >= 11, `Action font must be >=11px, got ${results.phone.actionFont}`);
  assert.deepEqual(results.errors, [], 'No pageerror exceptions');
} finally {
  writeFileSync(`${out}/result-library-e2e-20261021.json`, JSON.stringify(results, null, 2));
  await browser?.close();
}
console.log(JSON.stringify(results, null, 1));
