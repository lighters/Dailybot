import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, open, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const data = await mkdtemp(join(tmpdir(), 'dailybot-inbox-read-'));
const report = { synthetic: true, realProductHttp: true, checks: [], failures: [], errors: [], reads: [], writes: [] };
const env = { ...process.env, DAILYBOT_SEARCH_PROVIDER: 'faux' };
for (const key of ['DAILYBOT_FREE_GATEWAY_URL', 'DAILYBOT_ENTERPRISE_GATEWAY_URL', 'DAILYBOT_E2E_ENTERPRISE_FIXED']) {
  delete env[key];
}
const log = await open(join(out, 'host.log'), 'w');
const host = spawn(process.execPath, ['--import', 'tsx', 'scripts/e2e/inbox-read-host.mts', data], {
  cwd: process.cwd(), env, stdio: ['ignore', 'pipe', log.fd],
});
await log.close();
let browser;
let base;
let mode = 'real';
let sequence = 0;
const held = [];
const completed = new Set();
const errorText = '计划结果读取失败（合成503）';
const otherError = '其他读取域失败（合成503）';
const pause = ms => new Promise(accept => setTimeout(accept, ms));
async function until(read, label) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (await read()) return;
    await pause(20);
  }
  throw new Error(`Timed out: ${label}`);
}
function check(condition, label) {
  report.checks.push(label);
  if (!condition) report.failures.push(label);
}
async function api(path, body) {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: ${response.status}`);
  return response.json();
}
async function frame(page) {
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
}
async function view(page, name) {
  await frame(page);
  const box = page.locator('.inbox-panel');
  await box.scrollIntoViewIfNeeded();
  const result = { text: await box.innerText(), entries: await box.locator('.inbox-entry').count(),
    upcoming: (await box.locator('.inbox-upcoming').allInnerTexts()).join('\n'),
    localErrors: await box.getByRole('alert').allInnerTexts(), globalErrors: await page.locator('.error-banner').allInnerTexts() };
  await page.screenshot({ path: join(out, `${name}.png`) });
  return result;
}
function batch(name) {
  return held.filter(item => item.mode === name);
}
async function release(page, items, outcome = 'real') {
  for (const item of items) item.accept(outcome);
  await until(() => items.every(item => completed.has(item.request)), 'held actual response released');
  await frame(page);
}
async function pageFor(width, dailyId) {
  const page = await browser.newPage({ viewport: { width, height: width === 375 ? 812 : 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    if (request.url().startsWith(base) && !['GET', 'HEAD'].includes(request.method())) {
      report.writes.push({ method: request.method(), path: new URL(request.url()).pathname });
    }
  });
  await page.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', id);
  }, dailyId);
  await page.route('**/api/inbox', async route => {
    const request = ++sequence;
    const capturedMode = mode;
    const response = await route.fetch();
    const value = await response.json();
    report.reads.push({ request, mode: capturedMode, status: response.status(), items: value.items.length,
      upcoming: value.upcoming.map(plan => ({ name: plan.routineName, at: plan.at })) });
    let outcome = capturedMode === 'fail' ? 'fail' : 'real';
    if (capturedMode.startsWith('hold')) {
      outcome = await new Promise(accept => held.push({ request, mode: capturedMode, accept }));
    }
    if (page.isClosed()) return;
    if (outcome === 'fail') await route.fulfill({ status: 503, json: { error: errorText } });
    else await route.fulfill({ response });
    completed.add(request);
  });
  await page.goto(base);
  await page.locator('#chat-composer').waitFor();
  return page;
}
async function show(page) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  const before = sequence;
  await page.locator('.rail-results').click();
  await page.locator('.inbox-panel').waitFor();
  await until(() => sequence > before, 'opening results reads Inbox');
  await frame(page);
  check(sequence === before + 1, `one Inbox request per open (${mode})`);
}
async function reopen(page) {
  await page.getByRole('button', { name: '关闭面板', exact: true }).click();
  await show(page);
}
async function refresh(page) {
  const before = sequence;
  const response = page.waitForResponse(value => value.url().includes('/api/deliverables?'));
  await page.getByRole('button', { name: '刷新成果', exact: true }).click();
  await response;
  await frame(page);
  if (sequence > before) await until(() => completed.has(sequence), 'existing refresh Inbox response');
  await frame(page);
}
try {
  const port = await new Promise((accept, reject) => {
    let text = '';
    host.stdout.on('data', chunk => {
      text += chunk;
      const line = text.split('\n').find(line => line.startsWith('{'));
      if (line) accept(JSON.parse(line).port);
    });
    host.once('error', reject);
    host.once('exit', code => reject(new Error(`Owned host exited ${code}`)));
  });
  base = `http://127.0.0.1:${port}`;
  report.base = base;
  const health = await api('/api/health');
  assert.equal(health.instance, createHash('sha256').update(await realpath(data)).digest('hex').slice(0, 16));
  assert.equal((await api('/api/status')).mode, 'simulation');
  const seed = await api('/__fixture/seed');
  browser = await chromium.launch();
  const emptyPage = await pageFor(1280, seed.dailyId);
  await show(emptyPage);
  await until(() => completed.has(sequence), 'true empty actual200');
  const empty = await view(emptyPage, 'true-empty-1280');
  check(empty.text.includes('还没有计划运行过') && empty.text.includes('0 条'), 'only actual200 may confirm empty history');
  await emptyPage.locator('.rail-goals').click();
  await emptyPage.locator('[aria-label="目标列表"]').waitFor();
  await show(emptyPage);
  await until(() => completed.has(sequence), 'switching back from goals reads Inbox again');
  await emptyPage.close();
  await api('/__fixture/advance', {});
  const page = await pageFor(1280, seed.dailyId);
  mode = 'hold-initial';
  await show(page);
  await until(() => batch('hold-initial').length >= 1, 'first actual GET held');
  const initial = await view(page, 'loading-1280');
  check(initial.text.includes('—') && initial.text.includes('正在读取计划结果') && !initial.text.includes('还没有计划运行过'),
    'first pending is unknown, not zero/never-run');
  mode = 'fail';
  await release(page, batch('hold-initial'), 'fail');
  const failed = await view(page, 'unavailable-1280');
  check(failed.localErrors.some(text => text.includes(errorText)) && failed.globalErrors.length === 0
    && failed.text.includes('—') && !failed.text.includes('还没有计划运行过'), 'first503 is local unavailable without false empty');
  mode = 'real';
  const before = sequence;
  await refresh(page);
  const retried = await view(page, 'refresh-recovery-1280');
  check(sequence === before + 1 && retried.entries === 1 && retried.localErrors.length === 0,
    'existing refresh retries both resources and clears only the Inbox read error');
  // Reopening also works on the red baseline, allowing the later independent races to run.
  await reopen(page);
  await until(async () => await page.locator('.inbox-entry').count() === 1, 'accepted current snapshot');
  mode = 'hold-old-success';
  await reopen(page);
  await until(() => batch('hold-old-success').length >= 1, 'old actual200 held');
  const old = await view(page, 'snapshot-loading-1280');
  check(old.entries === 1 && old.text.includes('上次') && old.text.includes('正在读取计划结果'), 'refresh labels an old complete snapshot');
  mode = 'real';
  await api('/__fixture/advance', {});
  await until(async () => await page.locator('.inbox-entry').count() === 2, 'new actual200 shows second result');
  mode = 'hold-extra';
  await release(page, batch('hold-old-success'));
  const ordered = await view(page, 'older-success-after-new-1280');
  check(ordered.entries === 2 && ordered.upcoming.includes('第2版'), 'old actual200 cannot regress items or upcoming');
  await release(page, batch('hold-extra'));
  mode = 'real';
  await reopen(page);
  await until(async () => await page.locator('.inbox-entry').count() === 2, 'restore current two');
  mode = 'hold-older-pending';
  await reopen(page);
  await until(() => batch('hold-older-pending').length >= 1, 'older request before latest pending');
  mode = 'hold-newest-pending';
  await api('/__fixture/advance', {});
  await until(() => batch('hold-newest-pending').length >= 1, 'newest actual200 pending');
  await release(page, batch('hold-older-pending'));
  const pending = await view(page, 'old-success-while-new-pending-1280');
  check(pending.entries === 2 && pending.text.includes('正在读取计划结果'), 'older success cannot finish the newest pending read');
  mode = 'real';
  await release(page, batch('hold-newest-pending'));
  await until(async () => await page.locator('.inbox-entry').count() === 3, 'newest third result accepted');
  mode = 'hold-old-failure';
  await reopen(page);
  await until(() => batch('hold-old-failure').length >= 1, 'old failure read held');
  mode = 'real';
  await api('/__fixture/advance', {});
  await until(async () => await page.locator('.inbox-entry').count() === 4, 'new actual200 before old503');
  mode = 'hold-extra-failure';
  await release(page, batch('hold-old-failure'), 'fail');
  const noOldError = await view(page, 'old-error-after-new200-1280');
  check(noOldError.entries === 4 && noOldError.localErrors.length === 0 && noOldError.globalErrors.length === 0,
    'old503 cannot poison an accepted current snapshot or App error');
  await release(page, batch('hold-extra-failure'));
  mode = 'real';
  await page.route('**/api/goals', route => route.fulfill({ status: 503, json: { error: otherError } }));
  await api('/__fixture/advance', {});
  await page.locator('.error-banner').filter({ hasText: otherError }).waitFor();
  mode = 'fail';
  await refresh(page);
  const local = await view(page, 'separate-errors-1280');
  check(local.localErrors.some(text => text.includes(errorText)) && local.globalErrors.some(text => text.includes(otherError)),
    'Inbox failure preserves an existing unrelated App error');
  mode = 'real';
  await refresh(page);
  const recovered = await view(page, 'local-recovery-preserves-other-error-1280');
  check(recovered.entries === 5 && recovered.localErrors.length === 0 && recovered.globalErrors.some(text => text.includes(otherError)),
    'Inbox recovery clears no other read or business error');
  await page.close();
  for (const width of [1920, 375]) {
    const sized = await pageFor(width, seed.dailyId);
    mode = `hold-${width}`;
    await show(sized);
    await until(() => batch(`hold-${width}`).length >= 1, 'sized first GET held');
    const loading = await view(sized, `loading-${width}`);
    check(loading.text.includes('—') && !loading.text.includes('还没有计划运行过'), `${width}: first pending remains unknown`);
    mode = 'fail';
    await release(sized, batch(`hold-${width}`), 'fail');
    const unavailable = await view(sized, `unavailable-${width}`);
    check(unavailable.localErrors.some(text => text.includes(errorText)) && unavailable.globalErrors.length === 0,
      `${width}: read error is local and visible`);
    mode = 'real';
    await refresh(sized);
    const retriedCount = await sized.locator('.inbox-entry').count();
    check(retriedCount === 5, `${width}: existing refresh also retries Inbox`);
    if (retriedCount !== 5) {
      await reopen(sized);
      await until(async () => await sized.locator('.inbox-entry').count() === 5, 'red-baseline reopen fallback');
    }
    await view(sized, `ready-${width}`);
    check(await sized.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}: no horizontal overflow`);
    if (width === 375) {
      const chosen = sized.locator('.inbox-entry').first();
      const taskId = (await api('/api/inbox')).items[0].taskId;
      const seen = sized.waitForResponse(response => response.url().endsWith(`/bots/${seed.botId}/notifications/seen`)
        && response.request().method() === 'POST');
      await chosen.focus();
      await sized.keyboard.press('Enter');
      await sized.locator('.side-panel').waitFor({ state: 'detached' });
      await sized.locator(`#task-message-${taskId}-assistant`).waitFor();
      await seen;
      const audit = await api('/__fixture/audit');
      check(audit.items.every(item => !item.unread) && audit.tasks.length === 5,
        'original record navigation and seen receipt remain intact');
    }
    await sized.close();
  }
  const metrics = await api('/api/status');
  report.modelRequests = metrics.modelRequests;
  report.liveRequests = metrics.liveRequests;
  check(metrics.modelRequests === 0 && metrics.liveRequests === 0, 'no real, paid or simulated model requests');
  check(report.writes.every(item => item.path.endsWith('/notifications/seen')), 'only the original navigation read receipt may POST');
} catch (error) {
  report.errors.push(error instanceof Error ? error.stack : String(error));
} finally {
  for (const item of held) item.accept('real');
  if (browser) await browser.close();
  host.kill('SIGTERM');
  await until(() => host.exitCode !== null || host.signalCode !== null, 'owned host stopped');
  await writeFile(join(out, 'inbox-read-e2e.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ out, checks: report.checks.length, failures: report.failures, errors: report.errors }));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
