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

async function openScheduleFromCandidate(p, titleText) {
  if (await p.locator('.mobile-menu').isVisible() && !await p.locator('.sidebar.open').count()) {
    await p.locator('.mobile-menu').click();
  }
  await p.locator('.rail-results').click();
  await p.locator('.results-panel[aria-label="已保存成果"]').waitFor();
  await p.waitForFunction(() => !document.querySelector('.results-search')?.disabled);
  const candidates = p.locator('details.results-candidates');
  await candidates.waitFor();
  if (!await candidates.evaluate((el) => el.open)) await candidates.locator('summary').click();
  const response = await fetch(`${base}/api/deliverables?selection=candidate`);
  assert.equal(response.status, 200);
  const listing = (await response.json()).deliverables;
  const sourceIndex = listing.findIndex(item => item.taskId === seed.tasks.work);
  assert(sourceIndex >= 0, 'Original source task remains a candidate');
  const entries = candidates.locator('.result-entry');
  assert.equal(await entries.count(), listing.length);
  const entry = entries.nth(sourceIndex);
  assert((await entry.innerText()).includes(titleText));
  await entry.getByRole('button', { name: '历史与管理', exact: true }).click();
  await p.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
  const scheduleBtn = p.getByRole('button', { name: '按此方式定时做', exact: true });
  await scheduleBtn.waitFor();
  await scheduleBtn.click();
  await p.waitForSelector('.routine-source-choice');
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
  const d = await openPage({ width: 1280, height: 720 });
  await d.goto(base);
  await d.waitForSelector('.bot-item');
  await d.click('.bot-item[aria-label^="打开 会议助手"]');
  await d.locator('.bot-heading', { hasText: '会议助手' }).waitFor();
  await openScheduleFromCandidate(d, '项目晨报');
  results.form = {
    legend: await d.$eval('.routine-source-choice legend', (e) => e.textContent),
    options: await d.$$eval('.routine-source-choice label', (els) => els.map((e) => e.textContent.trim())),
    name: await d.$eval('.details-form input[maxlength="60"]', (e) => e.value),
    prompt: await d.$eval('.details-form textarea', (e) => e.value),
  };
  await d.$eval('.routine-source-choice', (e) => e.scrollIntoView({ block: 'center' }));
  await d.waitForTimeout(300);
  await d.screenshot({ path: `${out}/routine-source-form-desktop-20261018.png` });
  // One-off run one minute from now, Shanghai time, with the frozen snapshot.
  await d.getByLabel('执行计划').selectOption('once');
  const at = new Date(Date.now() + 90_000);
  const sh = new Date(at.getTime() + 8 * 3600_000).toISOString().slice(0, 16);
  await d.fill('.details-form input[type="datetime-local"]', sh);
  await d.click('.details-form button.details-primary');
  await d.waitForSelector('.routine-source');
  results.entry = await d.$eval('.routine-source', (e) => e.textContent);
  // Change the material after the plan was saved: a frozen plan must not see this.
  const detailsRes = await fetch(`${base}/api/bots/${seed.meeting}/details`);
  assert.equal(detailsRes.status, 200);
  const details = await detailsRes.json();
  const note = details.library[0];
  const originalContent = note.content;
  const patched = await fetch(`${base}/api/bots/${seed.meeting}/library/${note.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      expectedRevision: note.revision ?? 1,
      patch: { title: note.title, content: '修订后的记录：导出按钮已修复。' },
    }),
  });
  results.libraryPatched = patched.status;
  for (let i = 0; i < 6; i++) {
    const msgRes = await fetch(`${base}/api/bots/${seed.meeting}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: `无关消息 ${i}：请忽略`, requestId: `e2e-noise-${i}-${Date.now()}` }),
    });
    assert(msgRes.ok, `Noise message ${i} HTTP ${msgRes.status}`);
  }
  results.routine = details.routines.find((r) => r.source);
  // Wait for the scheduled execution.
  let run;
  for (let i = 0; i < 150; i++) {
    const chat = await (await fetch(`${base}/api/bots/${seed.meeting}/chat`)).json();
    run = chat.tasks.find((t) => t.origin === 'routine' && ['succeeded', 'failed'].includes(t.status));
    if (run) break;
    await d.waitForTimeout(1000);
  }
  // /chat lists tasks without model-only contexts and note text (presentChatTask); the task itself has them.
  const runFull = run ? await (await fetch(`${base}/api/tasks/${run.taskId}`)).json() : undefined;
  results.run = run
    ? {
        status: run.status,
        history: runFull.history,
        sourceContext: runFull.sourceContext,
        libraryContext: runFull.libraryContext?.map((n) => ({ title: n.title, revision: n.revision, content: n.content })),
        summarySnapshot: runFull.summarySnapshot ?? null,
        response: run.response,
      }
    : 'not executed within 150 s';
  await d.waitForTimeout(400);
  await d.click('.bot-item[aria-label^="打开 Daily"]');
  await d.click('.bot-item[aria-label^="打开 会议助手"]');
  await d.waitForTimeout(400);
  await d.screenshot({ path: `${out}/routine-source-run-desktop-20261018.png` });
  const m = await openPage({ width: 375, height: 812 });
  await m.goto(base);
  await m.locator('.mobile-menu').waitFor();
  await m.click('.mobile-menu');
  await m.click('.bot-item[aria-label^="打开 会议助手"]');
  await m.locator('.bot-heading', { hasText: '会议助手' }).waitFor();
  await openScheduleFromCandidate(m, '项目晨报');
  await m.screenshot({ path: `${out}/routine-source-form-mobile-20261018.png` });
  results.mobile = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth) };

  assert.match(results.form.legend, /基于成果/, 'Routine draft legend must show bound source');
  assert.equal(results.form.options.length, 2, 'Routine draft offers snapshot and latest material choices');
  assert.match(results.entry, /基于成果/, 'Saved routine row shows source binding');
  assert.equal(results.libraryPatched, 200, 'Patching library after saving routine succeeded');
  assert.equal(results.routine?.source?.materials, 'snapshot', 'Saved routine persisted snapshot material mode');
  assert.notEqual(results.run, 'not executed within 150 s', 'Scheduled routine executed within 150 s');
  assert.equal(results.run.status, 'succeeded', 'Scheduled routine run succeeded');
  assert.deepEqual(results.run.history, [], 'Source-bound routine runs with empty chat history');
  assert.equal(results.run.sourceContext?.taskId, seed.tasks.work, 'Run froze the source task context');
  assert.equal(results.run.libraryContext?.length, 1, 'Run froze the 1 source material note');
  assert.equal(results.run.libraryContext[0].content, originalContent, 'Frozen routine did not see patched material');
  assert.equal(results.mobile.horizontalScroll, false, 'No horizontal overflow on mobile');
  assert.deepEqual(results.errors, [], 'No pageerror exceptions');
} finally {
  writeFileSync(`${out}/routine-source-e2e-20261018.json`, JSON.stringify(results, null, 2));
  await browser?.close();
}
console.log(JSON.stringify(results, null, 1));
