// Product details/routine/goal HTTP and persisted facts are real; seed host writes only synthetic records, no model/mail calls.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base));
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const DEADLINE_MS = 15000;
const POLL_MS = 25;
async function api(path, body) {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: ${response.status}`);
  return response.json();
}
const deadline = Date.now() + DEADLINE_MS;
while (true) {
  try {
    if ((await fetch(base + '/api/status')).ok)
      break;
  }
  catch {
  }
  if (Date.now() > deadline)
    throw new Error('Temporary host unavailable');
  await new Promise(accept => setTimeout(accept, POLL_MS));
}
assert.equal((await api('/api/status')).mode, 'simulation');
const seed = await api('/__e2e/goal-plans');
const details = await api(`/api/bots/${seed.botId}/details`);
assert.equal(details.routines.find(plan => plan.id === seed.planId).nextRunAt, seed.original);
const time = value => new Date(value).toLocaleString('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
const browser = await chromium.launch();
const report = { synthetic: true, realProductHttp: true, checks: [], failures: [], errors: [], seed };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', id);
  }, seed.botId);
  await page.goto(base);
  await page.getByRole('button', { name: '目标', exact: true }).click();
  await page.getByRole('button', { name: /合成目标的计划时间/u }).click();
  const row = page.locator('.goal-plan').filter({ hasText: '下次继续跟进' });
  await row.getByText(/下次计划时间/u).waitFor();
  assert((await row.innerText()).includes(time(seed.original)));
  const paused = page.locator('.goal-plan').filter({ hasText: '暂停原因示例' });
  assert((await paused.innerText()).includes('暂停原因：合成计划已暂停，请先核对资料'));
  assert.equal(await paused.locator('.panel-row-warning').count(), 1);
  const toggle = row.getByRole('switch');
  await toggle.focus();
  await toggle.evaluate(element => {
    window.planToggle = element;
  });
  const advanced = await api('/__e2e/goal-plans/advance', {});
  await row.getByText(new RegExp(time(advanced.nextRunAt))).waitFor();
  assert(await page.evaluate(() => window.planToggle === document.activeElement && window.planToggle.isConnected));
  report.checks.push('actual details metadata and routine event update preserve focused switch');
  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await row.evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await page.screenshot({ path: join(out, `goal-plan-status-time-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  let releasePaused;
  let pausedRead;
  const pausedAllowed = new Promise(accept => {
    releasePaused = accept;
  });
  const pausedCaptured = new Promise(accept => {
    pausedRead = accept;
  });
  await page.route(new RegExp(`/api/bots/${seed.botId}/details$`), async (route) => {
    pausedRead();
    await pausedAllowed;
    await route.continue();
  });
  await page.getByRole('button', { name: '暂停', exact: true }).click();
  await page.getByText('已暂停', { exact: true }).first().waitFor();
  await pausedCaptured;
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
  const pending = await row.innerText();
  const savedPause = (await api(`/api/bots/${seed.botId}/details`)).routines.find(plan => plan.id === seed.planId);
  if (/计划已单独恢复|下次计划时间/u.test(pending) || !savedPause.paused || savedPause.pausedByGoal !== seed.goalId) {
    report.failures.push('a new goal revision cannot infer restoration from an old plan snapshot');
  }
  report.checks.push({ name: 'goal pause committed while matching details remain pending', pending,
    persistedPaused: savedPause.paused, marker: savedPause.pausedByGoal });
  releasePaused();
  await row.getByText('随目标暂停', { exact: true }).waitFor();
  const stored = (await api(`/api/bots/${seed.botId}/details`)).routines.find(plan => plan.id === seed.planId);
  assert(stored.paused && stored.pausedByGoal === seed.goalId);
  report.checks.push('real goal pause and marker agree with summary');
  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await row.evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await page.screenshot({ path: join(out, `goal-plan-status-product-${width}.png`) });
  }
  for (const external of [false, true]) {
    if (external) {
      await page.getByRole('button', { name: '暂停', exact: true }).click();
      await row.getByText('随目标暂停', { exact: true }).waitFor();
    }
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('button'))
      .find(button => button.textContent === '继续')?.disabled);
    let actor = page;
    if (external) {
      actor = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
      await actor.addInitScript(id => {
        localStorage.setItem('dailybot.onboarding.completed', 'true');
        localStorage.setItem('dailybot.selected', id);
      }, seed.botId);
      await actor.goto(base);
      await actor.getByRole('button', { name: '目标', exact: true }).click();
      await actor.getByRole('button', { name: /合成目标的计划时间/u }).click();
      await actor.locator('.goal-plan').filter({ hasText: '下次继续跟进' })
        .getByText('随目标暂停', { exact: true }).waitFor();
    }
    let releaseGoals;
    let goalsCaptured;
    const goalsAllowed = new Promise(accept => {
      releaseGoals = accept;
    });
    const goalsHeld = new Promise(accept => {
      goalsCaptured = accept;
    });
    const holdGoals = async (route) => {
      const response = await route.fetch();
      goalsCaptured();
      await goalsAllowed;
      await route.fulfill({ response });
    };
    await page.route(/\/api\/goals$/u, holdGoals);
    let releaseReceipt;
    const receiptAllowed = new Promise(accept => {
      releaseReceipt = accept;
    });
    let resumeReceipt;
    let resumePosts = 0;
    const actionUrl = `${base}/api/goals/${seed.goalId}/actions`;
    const holdReceipt = async (route) => {
      resumePosts++;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      resumeReceipt = await response.json();
      await receiptAllowed;
      await route.fulfill({ response });
    };
    const observedReceipt = external ? undefined : page.waitForResponse(response =>
      response.url() === actionUrl && response.request().method() === 'POST');
    if (!external) await page.route(actionUrl, holdReceipt);
    const activeDetails = page.waitForResponse(async (response) => {
      if (!response.url().endsWith(`/api/bots/${seed.botId}/details`) || !response.ok())
        return false;
      const value = await response.json();
      return value.routines.find(plan => plan.id === seed.planId)?.paused === false;
    });
    await actor.getByRole('button', { name: '继续', exact: true }).click();
    await activeDetails;
    await goalsHeld;
    await page.bringToFront();
    await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
    const pendingResume = await row.innerText();
    const goal = (await api('/api/goals')).goals.find(value => value.goalId === seed.goalId);
    const plan = (await api(`/api/bots/${seed.botId}/details`)).routines.find(value => value.id === seed.planId);
    if (goal.status !== 'active' || plan.paused || /计划已单独恢复|随目标暂停|下次计划时间/u.test(pendingResume)) {
      report.failures.push(`${external ? 'external' : 'local'} resume cannot combine new plans with an older goal`);
    }
    report.checks.push({ name: `${external ? 'external' : 'local'} resume without receipt waits for current goal snapshot`,
      pendingResume, persistedStatus: goal.status, persistedRevision: goal.revision, persistedPaused: plan.paused });
    if (!external) {
      assert.equal(resumePosts, 1);
      assert.equal(resumeReceipt?.revision, goal.revision);
      assert.equal(resumeReceipt?.status, 'active');
      assert.equal(await page.getByRole('button', { name: '继续', exact: true }).count(), 1);
      releaseReceipt();
      await (await observedReceipt).finished();
      await page.getByRole('button', { name: '暂停', exact: true }).waitFor();
      await row.getByText(/下次计划时间/u).waitFor();
      const acknowledgedSummary = await row.innerText();
      assert(acknowledgedSummary.includes(time(plan.nextRunAt)));
      assert(!/随目标暂停|计划已单独恢复/u.test(acknowledgedSummary));
      report.checks.push({ name: 'trusted local resume receipt updates goal and plan before the list GET finishes',
        acknowledgedRevision: resumeReceipt.revision, acknowledgedSummary, posts: resumePosts });
      assert.equal(resumePosts, 1);
      await page.unroute(actionUrl, holdReceipt);
    }
    releaseGoals();
    await page.getByRole('button', { name: '暂停', exact: true }).waitFor();
    await row.getByText(/下次计划时间/u).waitFor();
    await page.unroute(/\/api\/goals$/u, holdGoals);
    if (external)
      await actor.close();
  }
  let releaseUnknown;
  let unknownGoalsReady;
  let unknownPosts = 0;
  const unknownAllowed = new Promise(accept => {
    releaseUnknown = accept;
  });
  const unknownHeld = new Promise(accept => {
    unknownGoalsReady = accept;
  });
  const holdUnknownGoals = async (route) => {
    const response = await route.fetch();
    unknownGoalsReady();
    await unknownAllowed;
    await route.fulfill({ response });
  };
  await page.route(/\/api\/goals$/u, holdUnknownGoals);
  await page.route(new RegExp(`/api/goals/${seed.goalId}/actions$`), async (route) => {
    unknownPosts++;
    const response = await route.fetch();
    assert(response.ok());
    await route.abort('connectionfailed');
  });
  const unknownDetails = page.waitForResponse(async (response) => {
    if (!response.url().endsWith(`/api/bots/${seed.botId}/details`) || !response.ok())
      return false;
    const value = await response.json();
    return value.routines.find(plan => plan.id === seed.planId)?.paused === true;
  });
  await page.getByRole('button', { name: '暂停', exact: true }).click();
  await unknownDetails;
  await unknownHeld;
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
  const unknownPending = await row.innerText();
  const unknownGoal = (await api('/api/goals')).goals.find(value => value.goalId === seed.goalId);
  const unknownPlan = (await api(`/api/bots/${seed.botId}/details`)).routines.find(value => value.id === seed.planId);
  if (unknownGoal.status !== 'paused' || !unknownPlan.paused || /随目标暂停|已暂停|下次计划时间/u.test(unknownPending)) {
    report.failures.push('unknown write receipt must wait for the observed committed goal without rolling facts back');
  }
  releaseUnknown();
  await page.getByRole('button', { name: '继续', exact: true }).waitFor();
  await row.getByText('随目标暂停', { exact: true }).waitFor();
  await page.getByRole('alert').waitFor();
  assert.equal(unknownPosts, 1);
  report.checks.push({ name: 'lost write receipt reconciles persisted pause without another POST', unknownPending,
    persistedStatus: unknownGoal.status, persistedPaused: unknownPlan.paused, posts: unknownPosts });
  assert.equal((await api(`/api/bots/${seed.botId}/chat`)).tasks.length, 0);
}
finally {
  await browser.close();
  writeFileSync(join(out, 'goal-plan-status-e2e.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exitCode = report.errors.length || report.failures.length ? 1 : 0;
