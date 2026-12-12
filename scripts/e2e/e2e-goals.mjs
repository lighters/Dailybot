import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R7-01 direction A: the rail's 目标 opens the 目标 panel grouped by state; a row opens the goal's page; 暂停
// changes its state through the API. Seed: seed.mts, then seed-goals.mts <dir>, whose JSON is the first argument.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const goal = async id => (await (await fetch(`${base}/api/goals`)).json()).goals.find(g => g.goalId === id);
for (const [name, width, height] of [['1280', 1280, 720], ['1920', 1920, 1080], ['375', 375, 812]]) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const moduleURL = /\/assets\/GoalsPanel-[^/]+\.js$/u;
  const chunks = [];
  page.on('request', request => {
    if (moduleURL.test(request.url())) chunks.push(request.url());
  });
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.waitForSelector('#chat-composer');
  if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
  if (chunks.length) failures.push(`${name}-eager-goals`);
  const opener = page.locator('.rail-goals');
  if (width === 375) await opener.click();
  else {
    const warm = page.waitForResponse(moduleURL, { timeout: 5000 }).catch(() => undefined);
    if (width === 1280) await opener.hover();
    else await opener.focus();
    if (!(await warm)?.ok() || await page.locator('.side-panel').count()) failures.push(`${name}-prepare`);
    if (width === 1280) await opener.click();
    else await page.keyboard.press('Enter');
  }
  await page.locator('.side-panel .panel-title:has-text("目标")').waitFor();
  await page.locator('.side-panel .pending-group h3').nth(2).waitFor();
  if (chunks.length !== 1) failures.push(`${name}-goal-chunk`);
  const groups = await page.locator('.side-panel .pending-group h3').allInnerTexts();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/goals-panel-${name}.png` });
  await page.locator('.side-panel .result-open', { hasText: '跟进 AI 编程助手的进展' }).click();
  await page.locator('.side-panel .goal-actions').waitFor();
  await page.locator('.side-panel .goal-plan').first().waitFor();
  const actions = await page.locator('.side-panel .goal-actions button').allInnerTexts();
  // The step on the card is the first one; it is never shown as the current 下一步.
  const labels = await page.locator('.side-panel .goal-page > .panel-card > .panel-row:not(.goal-plan) small').allInnerTexts();
  await page.screenshot({ path: `${out}/goals-page-${name}.png` });
  results[name] = { groups, overflow, actions, labels, errors, chunks: chunks.length };
  if (labels.join('|') !== '状态|完成条件|每次交付|第一步|负责') failures.push(`${name}-labels`);
  // Grouped only by state (Owner 2026-10-27): no 等你决定 group, those cards are in 待处理.
  if (groups.join('|') !== '进行中|已暂停|已完成或结束' || overflow > 0 || actions.join('|') !== '暂停|标为完成|结束目标' || errors.length) {
    failures.push(name);
  }
  if (name === '1280') {
    // Link the plan, then pausing the goal pauses it and resuming brings it back.
    const planPaused = async () => (await (await fetch(`${base}/api/bots/${seed.botId}/details`)).json())
      .routines.find(r => r.id === seed.routineId)?.paused;
    // The switch follows the saved goal, so it flips once the link is stored; the keyboard stays on it.
    const toggle = page.locator('.side-panel .goal-plan', { hasText: '每周一页纸' }).locator('[role=switch]');
    await toggle.focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(() =>
      document.querySelector('.side-panel .goal-plan [role=switch]')?.getAttribute('aria-checked') === 'true');
    results.focusAfterLink = await page.evaluate(() => document.activeElement?.getAttribute('role') ?? '');
    await page.waitForTimeout(400);
    results.linked = (await goal(seed.goalId)).routineIds;
    await page.screenshot({ path: `${out}/goals-plan-linked-1280.png` });
    await page.locator('.side-panel .goal-actions button:has-text("暂停")').click();
    await page.locator('.side-panel .goal-actions button:has-text("继续")').waitFor();
    results.afterPause = (await goal(seed.goalId)).status;
    results.planPausedWithGoal = await planPaused();
    results.focusAfterPause = await page.evaluate(() => document.activeElement?.className ?? '');
    await page.locator('.side-panel .goal-actions button:has-text("继续")').click();
    await page.locator('.side-panel .goal-actions button:has-text("暂停")').waitFor();
    results.afterResume = (await goal(seed.goalId)).status;
    results.planBackWithGoal = await planPaused() === false;
    await page.locator('.side-panel .goal-actions button:has-text("结束目标")').click();
    results.armed = await page.locator('.side-panel .goal-actions button:has-text("确认结束")').isVisible();
    // The confirm names the goal, since the page's title may be scrolled away by then; the page shows no revision.
    const armedButton = page.locator('.side-panel .goal-actions button:has-text("确认结束")');
    results.confirmLabel = await armedButton.textContent();
    // The armed button keeps its danger fill under the pointer instead of the generic hover grey.
    await page.mouse.move(0, 0);
    const restFill = await armedButton.evaluate(el => getComputedStyle(el).backgroundColor);
    await armedButton.hover();
    results.armedFillKept = await armedButton.evaluate(el => getComputedStyle(el).backgroundColor) === restFill;
    results.caption = await page.locator('.side-panel .goal-page > .details-caption').first().innerText();
    await page.locator('.side-panel .goal-actions button:has-text("确认结束")').scrollIntoViewIfNeeded();
    results.stillActive = (await goal(seed.goalId)).status;
    await page.screenshot({ path: `${out}/goals-confirm-end-1280.png` });
    if (results.afterPause !== 'paused' || results.focusAfterPause !== 'panel-top-title' || results.afterResume !== 'active'
      || !results.armed || results.stillActive !== 'active'
      || results.confirmLabel !== '确认结束「跟进 AI 编程助手的进…」（不能撤销）' || !results.armedFillKept
      || /第 \d+ 版/u.test(results.caption)
      || !results.linked?.includes(seed.routineId)
      || results.planPausedWithGoal !== true || !results.planBackWithGoal || results.focusAfterLink !== 'switch') {
      failures.push('actions');
    }
  }
  await page.context().close();
}
await browser.close();
writeFileSync(`${out}/goals-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ failures, afterPause: results.afterPause, afterResume: results.afterResume }));
if (failures.length) process.exit(1);
