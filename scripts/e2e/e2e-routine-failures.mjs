import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// A plan that failed three times in a row paused itself; its row in 助手详情 says why and what to do. A plan waiting
// for today's budget says it will run once budget is back.
const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const READ_TIMEOUT_MS = 5000;
assert(/^http:\/\/127\.0\.0\.1:\d+$/u.test(base), `DAILYBOT_E2E_BASE must be loopback HTTP: ${base}`);
assert(seed?.bot && seed?.pausedRoutine?.id && seed?.waitingRoutine?.id, 'seed metadata missing routine ids');
assert(Array.isArray(seed?.taskIds) && seed.taskIds.length === 3, 'seed metadata must carry 3 taskIds');
mkdirSync(out, { recursive: true });

async function apiJson(path) {
  const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
  assert.equal(response.status, 200, `${path}: expected HTTP 200, got ${response.status}`);
  return response.json();
}

const status = await apiJson('/api/status');
assert.equal(status.mode, 'simulation');
const beforeDetails = await apiJson(`/api/bots/${seed.bot}/details`);
const beforeChat = await apiJson(`/api/bots/${seed.bot}/chat?limit=50`);
const pausedApi = beforeDetails.routines.find(r => r.id === seed.pausedRoutine.id);
const waitingApi = beforeDetails.routines.find(r => r.id === seed.waitingRoutine.id);
assert(pausedApi, 'paused routine missing from details API');
assert.equal(pausedApi.paused, true);
assert.equal(pausedApi.lastTaskId, seed.taskIds[2]);
assert.equal(pausedApi.revision, seed.pausedRoutine.revision);
assert(pausedApi.lastError?.includes('连续 3 次没有完成'), 'paused routine lastError mismatch');
assert.equal(pausedApi.lastError, seed.pausedRoutine.lastError);
assert(waitingApi, 'waiting routine missing from details API');
assert.equal(waitingApi.paused, false);
assert.equal(waitingApi.revision, seed.waitingRoutine.revision);
assert.equal(waitingApi.lastError, '等待每日模型预算恢复');

const beforeTaskIds = beforeChat.tasks.map(task => task.taskId);
assert.equal(beforeTaskIds.length, 3, 'expected exactly 3 tasks on routine bot chat');
for (const taskId of seed.taskIds) {
  assert(beforeTaskIds.includes(taskId), `chat tasks missing ${taskId}`);
  const task = await apiJson(`/api/tasks/${taskId}`);
  assert.equal(task.taskId, taskId);
  assert.equal(task.botId, seed.bot);
  assert.equal(task.status, 'failed');
  assert.equal(task.origin, 'routine');
  assert.equal(task.routineExecution?.routineId, seed.pausedRoutine.id);
  assert.equal(task.routineExecution?.revision, 1);
  assert.equal(task.error, '合成：资料来源无法读取');
}

const results = {};
const failures = [];
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
try {
  for (const [name, width, height] of [['desktop', 1280, 720], ['wide', 1920, 1080], ['phone', 375, 812]]) {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    const httpErrors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', res => {
      if (res.url().startsWith(`${base}/api/`) && res.status() >= 400) {
        httpErrors.push(`${res.status()} ${new URL(res.url()).pathname}`);
      }
    });
    page.on('requestfailed', req => {
      if (req.url().startsWith(`${base}/api/`) && new URL(req.url()).pathname !== '/api/events') {
        httpErrors.push(`FAILED ${new URL(req.url()).pathname}: ${req.failure()?.errorText ?? 'unknown'}`);
      }
    });
    await page.addInitScript(bot => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.selected', bot);
    }, seed.bot);
    await page.goto(base);
    const heading = page.locator('.bot-heading', { hasText: seed.botName });
    await heading.waitFor({ state: 'visible' });
    await heading.click();
    await page.locator('.side-panel').waitFor({ state: 'visible' });

    const pausedDel = page.getByRole('button', { name: `删除计划“${seed.pausedRoutine.name}”`, exact: true });
    const waitingDel = page.getByRole('button', { name: `删除计划“${seed.waitingRoutine.name}”`, exact: true });
    const pausedRow = page.locator('.panel-row').filter({ has: pausedDel });
    const waitingRow = page.locator('.panel-row').filter({ has: waitingDel });
    await pausedRow.waitFor({ state: 'visible' });
    await waitingRow.waitFor({ state: 'visible' });
    await pausedRow.locator('.panel-row-warning').last().waitFor({ state: 'visible' });
    await waitingRow.locator('.panel-row-warning').last().waitFor({ state: 'visible' });
    await pausedRow.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));

    const pausedCount = await pausedRow.count();
    const waitingCount = await waitingRow.count();
    const pausedSwitch = pausedRow.getByRole('switch');
    const waitingSwitch = waitingRow.getByRole('switch');
    const pausedChecked = await pausedSwitch.getAttribute('aria-checked');
    const pausedAria = await pausedSwitch.getAttribute('aria-label');
    const waitingChecked = await waitingSwitch.getAttribute('aria-checked');
    const waitingAria = await waitingSwitch.getAttribute('aria-label');
    const text = await pausedRow.innerText();
    const waiting = await waitingRow.innerText();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await page.screenshot({ path: join(out, `routine-failures-${name}-20261022.png`) });
    const checks = {
      rowCounts: pausedCount === 1 && waitingCount === 1,
      pausedSwitch: pausedChecked === 'false' && pausedAria === `恢复 ${seed.pausedRoutine.name}`,
      waitingSwitch: waitingChecked === 'true' && waitingAria === `暂停 ${seed.waitingRoutine.name}`,
      pausedReason: text.includes('已暂停') && text.includes(pausedApi.lastError),
      waitingReason: waiting.includes('等待可用预算') && waiting.includes('今天的模型预算已用完，预算恢复后会补跑一次'),
      noOverflow: overflow <= 0,
      noErrors: errors.length === 0 && httpErrors.length === 0,
    };
    results[name] = { text, waiting, pausedChecked, waitingChecked, overflow, errors, httpErrors, checks };
    if (Object.values(checks).some(ok => !ok)) failures.push(name);
    await context.close();
  }
} finally {
  await browser.close();
}

const afterDetails = await apiJson(`/api/bots/${seed.bot}/details`);
const afterChat = await apiJson(`/api/bots/${seed.bot}/chat?limit=50`);
assert.deepEqual(afterChat.tasks.map(task => task.taskId).sort(), [...beforeTaskIds].sort(), 'browsing must not add tasks');
assert.equal((await apiJson('/api/status')).liveRequests, status.liveRequests, 'browsing must not reserve model calls');
const pausedAfter = afterDetails.routines.find(r => r.id === seed.pausedRoutine.id);
const waitingAfter = afterDetails.routines.find(r => r.id === seed.waitingRoutine.id);
assert.equal(pausedAfter?.revision, pausedApi.revision, 'browsing must not change paused routine revision');
assert.equal(pausedAfter?.paused, true);
assert.equal(pausedAfter?.lastTaskId, seed.taskIds[2]);
assert.equal(waitingAfter?.revision, waitingApi.revision, 'browsing must not change waiting routine revision');
assert.equal(waitingAfter?.paused, false);
assert.equal(waitingAfter?.lastError, '等待每日模型预算恢复');

const report = {
  api: { pausedRevision: pausedApi.revision, waitingRevision: waitingApi.revision, taskIds: beforeTaskIds },
  results,
  failures,
};
writeFileSync(join(out, 'routine-failures-e2e-20261022.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report));
if (failures.length) process.exit(1);
