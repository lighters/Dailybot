// Usage: pnpm e2e e2e-recovery-retry.mjs --keep (recovery-retry-host.mts, no seed, Faux only).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE;
const playwright = process.env.DAILYBOT_E2E_PLAYWRIGHT;
const executablePath = process.env.DAILYBOT_E2E_CHROME;
assert(out && base && playwright && executablePath, 'Expected output, isolated base and browser environment');
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/u);
mkdirSync(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)(playwright);
const report = { simulation: true, cases: [], screenshots: [], pageErrors: [] };
const browser = await chromium.launch({ executablePath, headless: true });
async function json(path, body) {
  const response = await fetch(`${base}${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `HTTP ${response.status}: ${path}`);
  return response.json();
}
const state = taskId => json(`/__e2e/recovery-state?taskId=${encodeURIComponent(taskId)}`);
const control = (taskId, action) => json('/__e2e/recovery-control', { taskId, action });
const projectionText = '执行结果已保存，等待同步到聊天 · 下次尝试';
const runtimeText = '等待恢复执行 · 下次尝试';
const STATE_TIMEOUT_MS = 15000;
const STATE_POLL_MS = 50;
async function waitState(page, taskId, predicate) {
  // Poll the actual backend condition and return that same snapshot, never a later second read.
  const deadline = Date.now() + STATE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const observed = await state(taskId);
    const matches = predicate === 'waiting'
      ? Boolean(observed.task.recoveryRetry)
      : observed.task.status === predicate;
    if (matches) return observed;
    assert(!page.isClosed());
    await delay(STATE_POLL_MS);
  }
  throw new Error(`Timed out waiting for synthetic task ${taskId}: ${predicate}`);
}
async function send(page, prompt) {
  const response = page.waitForResponse(response =>
    response.request().method() === 'POST' && /\/api\/bots\/[^/]+\/messages$/u.test(new URL(response.url()).pathname));
  await page.locator('#chat-composer').fill(prompt);
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  const task = await (await response).json();
  assert(task.taskId, 'Product admission returns a stable task id');
  return task.taskId;
}
async function shots(page, name, text) {
  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    const notice = page.getByText(text, { exact: false }).first();
    await notice.scrollIntoViewIfNeeded();
    await notice.waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const stop = page.getByRole('button', { name: '停止这项任务', exact: true });
    const stopLayout = await stop.evaluate(button => {
      const box = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      return { width: box.width, right: box.right, whiteSpace: style.whiteSpace, flexShrink: style.flexShrink };
    });
    assert.equal(stopLayout.whiteSpace, 'nowrap', `${width}: stop label must not wrap`);
    assert.equal(stopLayout.flexShrink, '0', `${width}: stop remains a real touch/click target`);
    assert(stopLayout.width >= 40 && stopLayout.right <= width, `${width}: stop target stays inside viewport`);
    const path = join(out, `recovery-${name}-${width}.png`);
    await page.screenshot({ path });
    report.screenshots.push(path);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  const explore = page.locator('.connect-card-link');
  if (await explore.isVisible()) await explore.click();
  await page.locator('#chat-composer').waitFor();

  const projectionId = await send(page, '合成投影等待：整理离线验收清单甲');
  const before = await waitState(page, projectionId, 'waiting');
  report.cases.push({ name: 'projection-wait-observed', snapshot: before });
  assert.equal(before.task.recoveryRetry.stage, 'projection');
  assert.equal(before.replies, 0);
  assert(before.calls > 0, 'Real Faux call has completed before projection failure');
  const waiting = page.getByText(projectionText, { exact: false }).first();
  await waiting.waitFor();
  assert.match(await waiting.innerText(), /11\/2 12:00:\d{2}（上海时间）/u);
  await shots(page, 'projection-waiting', projectionText);
  await page.reload();
  await page.getByText(projectionText, { exact: false }).first().waitFor();
  await shots(page, 'projection-refreshed', projectionText);
  const afterRefresh = await state(projectionId);
  assert.deepEqual(afterRefresh.task.recoveryRetry, before.task.recoveryRetry, 'Refresh preserves the durable retry deadline');
  assert.equal(afterRefresh.attempts, before.attempts, 'Frozen clock prevents premature retry');
  await control(projectionId, 'release');
  await control(projectionId, 'tick');
  assert.equal((await state(projectionId)).task.status, 'running', 'Unlock alone does not bypass the deadline');
  await control(projectionId, 'advance');
  const recovered = await waitState(page, projectionId, 'succeeded');
  assert.equal(recovered.replies, 1, 'Recovery publishes exactly one assistant reply');
  assert.equal(recovered.calls, before.calls, 'Saved RunResult needs no new model request');
  assert.equal(recovered.modelAttempts, before.modelAttempts);
  assert.equal(recovered.task.runId, before.task.runId);
  assert.equal(recovered.task.conversationId, before.task.conversationId);
  assert.equal(recovered.task.recoveryRetry, undefined);
  await page.locator(`#task-message-${projectionId}-assistant`).waitFor();
  await control(projectionId, 'tick');
  await page.reload();
  await page.locator(`#task-message-${projectionId}-assistant`).waitFor();
  assert.equal((await state(projectionId)).replies, 1);
  report.cases.push({ name: 'projection-refresh-recover-once-no-new-calls', before, recovered });

  const stopId = await send(page, '合成投影等待：停止后不得复活的离线清单乙');
  const stopBefore = await waitState(page, stopId, 'waiting');
  assert.equal(stopBefore.task.recoveryRetry.stage, 'projection');
  await page.getByText(projectionText, { exact: false }).first().waitFor();
  const cancelResponse = page.waitForResponse(response => response.url().endsWith(`/api/tasks/${stopId}/cancel`));
  await page.getByRole('button', { name: '停止这项任务', exact: true }).click();
  assert((await cancelResponse).ok(), 'Existing stop button acknowledges cancellation without advancing clock');
  const stopped = await waitState(page, stopId, 'cancelled');
  assert.equal(stopped.task.recoveryRetry, undefined);
  await control(stopId, 'release');
  await control(stopId, 'advance');
  await page.reload();
  await page.locator('#chat-composer').waitFor();
  const stillStopped = await state(stopId);
  report.cases.push({ name: 'stop-immediate-deadline-never-revives', before: stopBefore, stopped, after: stillStopped });
  assert.equal(stillStopped.task.status, 'cancelled');
  assert.equal(stillStopped.replies, 0);
  assert.equal(stillStopped.calls, stopBefore.calls);
  assert.equal(stillStopped.attempts, stopBefore.attempts);

  const runtimeId = await send(page, '合成运行时等待：等待恢复的离线清单丙');
  const runtimeBefore = await waitState(page, runtimeId, 'waiting');
  assert.equal(runtimeBefore.task.recoveryRetry.stage, 'runtime');
  assert.equal(runtimeBefore.calls, 0, 'Runtime interruption happened before any model request');
  await page.getByText(runtimeText, { exact: false }).first().waitFor();
  await shots(page, 'runtime-waiting', runtimeText);
  await page.reload();
  await page.getByText(runtimeText, { exact: false }).first().waitFor();
  assert.deepEqual((await state(runtimeId)).task.recoveryRetry, runtimeBefore.task.recoveryRetry);
  await control(runtimeId, 'release');
  await control(runtimeId, 'advance');
  const runtimeAfter = await waitState(page, runtimeId, 'succeeded');
  assert.equal(runtimeAfter.replies, 1);
  assert(runtimeAfter.modelAttempts > 0, 'Released runtime performs its normal Faux execution');
  await control(runtimeId, 'tick');
  assert.equal((await state(runtimeId)).modelAttempts, runtimeAfter.modelAttempts);
  report.cases.push({ name: 'runtime-wait-refresh-and-resume', before: runtimeBefore, after: runtimeAfter });

  const failedId = await send(page, '合成模型失败：正常失败不得自动重试的离线清单丁');
  const failed = await waitState(page, failedId, 'failed');
  assert.equal(failed.task.recoveryRetry, undefined);
  await control(failedId, 'advance');
  await page.reload();
  await page.locator('#chat-composer').waitFor();
  const failedAfter = await state(failedId);
  assert.equal(failedAfter.task.status, 'failed');
  assert.equal(failedAfter.calls, failed.calls);
  assert.equal(failedAfter.modelAttempts, failed.modelAttempts);
  assert.equal(failedAfter.attempts, 0);
  assert.equal(failedAfter.replies, 0);
  report.cases.push({ name: 'ordinary-model-failure-is-terminal', before: failed, after: failedAfter });
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = String(error);
  throw error;
} finally {
  writeFileSync(join(out, 'recovery-retry-e2e.json'), `${JSON.stringify(report, null, 2)}\n`);
  await browser.close();
}
