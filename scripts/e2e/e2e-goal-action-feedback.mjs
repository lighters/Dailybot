// Real product HTTP writes and receipts, isolated synthetic data; browser reads observe completion without editing DTOs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const repo = process.cwd();
const sourceSha256 = createHash('sha256').update(readFileSync(join(repo, 'web/src/GoalsPanel.tsx'))).digest('hex');
let base;
const reportDir = resolve(process.argv[2]);
mkdirSync(reportDir, { recursive: true });
const fixtureDir = mkdtempSync(join(reportDir, 'data-'));
const errors = [];
const results = [];
const DEADLINE_MS = 12000;
const POLL_MS = 20;
const WATCHDOG_MS = 120000;
const pause = ms => new Promise(accept => setTimeout(accept, ms));
async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    if (await read())
      return;
    await pause(POLL_MS);
  }
  throw new Error('Timed out: ' + label);
}
const gate = () => {
  let release;
  const promise = new Promise(accept => {
    release = accept;
  });
  return { promise, release };
};
let activeHost;
let activeBrowser;
let releases = [];
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    if (interrupted)
      return;
    interrupted = true;
    for (const release of releases)
      release();
    if (activeBrowser)
      void activeBrowser.close();
    activeHost?.kill('SIGTERM');
  });
const watchdog = setTimeout(() => process.emit('SIGTERM'), WATCHDOG_MS);
async function api(path) {
  const response = await fetch(base + path);
  assert(response.ok, `${path} ${response.status}`);
  return response.json();
}
async function openGoal(page, letter) {
  await page.getByRole('button', { name: new RegExp(`^边界目标 ${letter}`) }).click();
  await page.locator('.panel-top-title').filter({ hasText: `边界目标 ${letter}` }).waitFor();
  await page.getByRole('switch', { name: `「边界计划 ${letter}」属于这个目标` }).waitFor();
}
async function visit(page, letter) {
  await page.getByRole('button', { name: '返回目标', exact: true }).click();
  await openGoal(page, letter);
}
async function snapshot(page, letter) {
  const control = page.getByRole('switch', { name: `「边界计划 ${letter}」属于这个目标` });
  return { title: await page.locator('.panel-top-title').innerText(), alerts: await page.getByRole('alert').allTextContents(),
    focusedSwitch: await control.evaluate(el => document.activeElement === el),
    focused: await page.evaluate(() => ({ tag: document.activeElement?.tagName, text: document.activeElement?.textContent,
      aria: document.activeElement?.getAttribute('aria-label') })),
    confirmingEnd: await page.getByRole('button', { name: new RegExp(`确认结束「边界目标 ${letter}」`) }).count() };
}
async function run(mode) {
  const data = join(fixtureDir, mode);
  const bound = createServer();
  await new Promise((accept, reject) => {
    bound.once('error', reject);
    bound.listen(0, '127.0.0.1', accept);
  });
  const port = bound.address().port;
  base = `http://127.0.0.1:${port}`;
  await new Promise(accept => bound.close(accept));
  const log = openSync(join(reportDir, mode + '.host.log'), 'w');
  const env = { ...process.env, DAILYBOT_PORT: String(port), DAILYBOT_BIND_HOST: '127.0.0.1',
    DAILYBOT_SEARCH_PROVIDER: 'faux' };
  delete env.DAILYBOT_FREE_GATEWAY_URL;
  delete env.DAILYBOT_ENTERPRISE_GATEWAY_URL;
  const host = spawn(process.execPath, ['--import', 'tsx', 'scripts/e2e/goal-action-feedback-host.mts', data], {
    cwd: repo, env, stdio: ['ignore', log, log],
  });
  activeHost = host;
  closeSync(log);
  let browser;
  const receiptGate = gate();
  const fetchGate = gate();
  const refreshGate = gate();
  releases = [receiptGate.release, fetchGate.release, refreshGate.release];
  try {
    await until(async () => {
      try {
        return (await fetch(base + '/api/health')).ok;
      }
      catch {
        return false;
      }
    }, 'own host');
    assert.equal((await api('/api/health')).instance, createHash('sha256').update(realpathSync(data)).digest('hex').slice(0, 16));
    assert.equal((await api('/api/status')).mode, 'simulation');
    const { seeds } = await api('/__e2e/action-seeds');
    const a = seeds.find(seed => seed.letter === 'A');
    const b = seeds.find(seed => seed.letter === 'B');
    browser = await chromium.launch();
    activeBrowser = browser;
    async function makePage() {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(id => {
        localStorage.setItem('dailybot.onboarding.completed', 'true');
        localStorage.setItem('dailybot.selected', id);
        const realFetch = window.fetch.bind(window);
        window.activeApi = 0;
        window.goalReadEnds = 0;
        window.fetch = async (...args) => {
          window.activeApi++;
          try {
            const response = await realFetch(...args);
            await response.clone().arrayBuffer();
            if (response.url.endsWith('/api/goals'))
              window.goalReadEnds++;
            return response;
          }
          finally {
            window.activeApi--;
          }
        };
      }, a.botId);
      await page.goto(base);
      await page.getByRole('button', { name: '目标', exact: true }).click();
      await openGoal(page, 'A');
      return page;
    }
    const page = await makePage();
    const conflict = mode.includes('409');
    const link = mode.startsWith('link');
    const aba = mode.endsWith('aba');
    const arming = mode.includes('arming');
    const current = mode.endsWith('current');
    let started = 0;
    let receipt;
    const path = `/api/goals/${a.goalId}/${link ? 'routines' : 'actions'}`;
    await page.route(new RegExp(path + '$'), async (route) => {
      assert.equal(route.request().method(), 'POST');
      started++;
      if (conflict)
        await fetchGate.promise;
      const response = await route.fetch();
      receipt = { status: response.status(), body: await response.json(), request: route.request().postDataJSON() };
      await receiptGate.promise;
      await route.fulfill({ response });
    });
    if (link)
      await page.getByRole('switch', { name: '「边界计划 A」属于这个目标' }).click();
    else
      await page.getByRole('button', { name: '暂停', exact: true }).click();
    await until(() => started === 1, 'UI post started');
    if (conflict) {
      const other = await makePage();
      await other.getByRole('button', { name: '暂停', exact: true }).click();
      await other.getByRole('button', { name: '继续', exact: true }).waitFor();
      const changed = (await api('/api/goals')).goals.find(goal => goal.goalId === a.goalId);
      assert.equal(changed.revision, a.revision + 1);
      fetchGate.release();
    }
    await until(() => Boolean(receipt), 'actual response captured');
    assert.equal(receipt.status, conflict ? 409 : 200);
    await page.bringToFront();
    if (!current)
      await visit(page, 'B');
    if (aba)
      await visit(page, 'A');
    const target = aba || current ? 'A' : 'B';
    const control = page.getByRole('switch', { name: `「边界计划 ${target}」属于这个目标` });
    await control.focus();
    const before = await snapshot(page, target);
    assert(before.focusedSwitch);
    assert.equal(before.alerts.length, 0);
    let heldReads = 0;
    if (arming)
      await page.route(/\/api\/goals$/, async (route) => {
        const response = await route.fetch();
        heldReads++;
        await refreshGate.promise;
        await route.fulfill({ response });
      });
    const goalReadBefore = await page.evaluate(() => window.goalReadEnds);
    receiptGate.release();
    let armed;
    if (arming) {
      await until(() => heldReads > 0, 'ACK refresh held');
      const end = page.getByRole('button', { name: '结束目标', exact: true });
      await until(async () => !await end.isDisabled(), 'new goal button enabled while old refresh pending');
      await end.click();
      armed = await snapshot(page, target);
      assert.equal(armed.confirmingEnd, 1);
      refreshGate.release();
    }
    await page.waitForFunction(previous => window.goalReadEnds > previous && window.activeApi === 0, goalReadBefore);
    await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
    const after = await snapshot(page, target);
    const stored = (await api('/api/goals')).goals;
    const storedA = stored.find(goal => goal.goalId === a.goalId);
    const storedB = stored.find(goal => goal.goalId === b.goalId);
    const tasks = (await api(`/api/bots/${a.botId}/chat`)).tasks.length + (await api(`/api/bots/${b.botId}/chat`)).tasks.length;
    assert.equal(tasks, 0);
    assert.equal(storedB.revision, b.revision);
    assert.equal(storedB.status, 'active');
    assert.equal(storedA.status, 'paused');
    assert.equal(started, 1);
    const result = { mode, response: receipt, target, before, armed, after,
      stored: { a: { status: storedA.status, revision: storedA.revision }, b: { status: storedB.status, revision: storedB.revision } },
      tasks, oldPostCount: started, leakedError: !current && conflict && after.alerts.length > 0,
      stoleFocus: !current && !conflict && !arming && !after.focusedSwitch,
      clearedNewConfirmation: arming && after.confirmingEnd === 0,
      missingCurrentFeedback: current && (conflict ? after.alerts.length !== 1 : after.focused.tag !== 'STRONG') };
    await page.screenshot({ path: join(reportDir, mode + '.png') });
    writeFileSync(join(reportDir, mode + '.json'), JSON.stringify(result, null, 2));
    results.push(result);
    console.log(JSON.stringify({ mode, status: receipt.status, target, leakedError: result.leakedError,
      stoleFocus: result.stoleFocus, clearedNewConfirmation: result.clearedNewConfirmation, tasks }));
  }
  finally {
    for (const release of releases)
      release();
    if (browser)
      await browser.close();
    activeBrowser = undefined;
    host.kill('SIGTERM');
    try {
      await until(() => host.exitCode !== null || host.signalCode !== null, 'own host stopped');
    }
    catch {
      host.kill('SIGKILL');
    }
    activeHost = undefined;
  }
}
try {
  for (const mode of ['act-200-b', 'act-200-aba', 'act-409-b', 'act-409-aba', 'link-409-b', 'act-200-arming-b',
    'act-200-current', 'act-409-current', 'link-409-current'])
    await run(mode);
  const report = { sourceSha256, reportDir, fixtureDir, synthetic: true, realProductHttp: true, errors, results };
  writeFileSync(join(reportDir, 'report.json'), JSON.stringify(report, null, 2));
  process.exitCode = errors.length || results.some(value => value.leakedError || value.stoleFocus
    || value.clearedNewConfirmation || value.missingCurrentFeedback) ? 1 : 0;
  console.log(JSON.stringify({ report: join(reportDir, 'report.json'), fixtureDir, cases: results.length, exitCode: process.exitCode }));
}
finally {
  clearTimeout(watchdog);
}
