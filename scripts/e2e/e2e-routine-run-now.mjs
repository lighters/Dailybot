import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use an isolated loopback Faux host');
const WAIT_MS = 30_000;
const POLL_MS = 100;
const READ_MS = 5000;
const results = {};
const failures = [];
const viewports = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1080 }],
  ['phone', { width: 375, height: 812 }],
];
let browser;
async function get(path) {
  const response = await fetch(base + path, { signal: AbortSignal.timeout(READ_MS) });
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  return response.json();
}
async function routines() {
  return (await get(`/api/bots/${seed.meeting}/details`)).routines;
}
async function terminal(taskId) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const task = await get(`/api/tasks/${taskId}`);
    if (!['queued', 'running'].includes(task.status)) return task;
    await new Promise(accept => setTimeout(accept, POLL_MS));
  }
  throw new Error('The actual manual task did not settle');
}
try {
  const initialStatus = await get('/api/status');
  assert.equal(initialStatus.mode, 'simulation');
  browser = await chromium.launch();
  for (const [name, viewport] of viewports) {
    let context;
    const errors = [];
    try {
      const planName = `合成晨报 ${name}`;
      const countBefore = (await routines()).length;
      const created = await fetch(`${base}/api/bots/${seed.meeting}/routines`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(READ_MS),
        body: JSON.stringify({
          name: planName, prompt: `合成检查：出今天的晨报（${name}）`, requestId: `run-now-${name}`,
          schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1, 2, 3, 4, 5], times: ['09:00'] },
        }),
      });
      assert.equal(created.status, 201);
      const plan = await created.json();
      assert.equal(plan.botId, seed.meeting);
      assert.equal(plan.name, planName);
      assert.equal(plan.revision, 1);
      const saved = await routines();
      assert.equal(saved.length, countBefore + 1);
      const before = saved.find(value => value.id === plan.id);
      assert(before?.nextRunAt);
      const tasksBefore = (await get(`/api/bots/${seed.meeting}/chat`)).tasks.length;
      context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(id => {
        localStorage.setItem('dailybot.onboarding.completed', 'true');
        localStorage.setItem('dailybot.selected', id);
      }, seed.meeting);
      await page.goto(base);
      if (name === 'phone') await page.locator('.mobile-menu').click();
      await page.locator('.bot-item[aria-label^="打开 会议助手"]').click();
      assert.equal(await page.locator('.bot-heading strong').innerText(), '会议助手');
      await page.locator('.bot-heading').click();
      const row = page.locator('button.panel-row-main').filter({ has: page.getByText(planName, { exact: true }) });
      await row.waitFor();
      assert.equal(await row.count(), 1, 'Open the exact saved plan button, not the responsibility summary');
      await row.click();
      const box = page.locator('.routine-last-run');
      await box.waitFor();
      assert.equal(await page.locator('.panel-top-title').innerText(), '编辑计划');
      assert.equal(await page.locator('.details-form label:has-text("名称") input').inputValue(), planName);
      const initial = await box.textContent();
      const running = page.waitForResponse(response => response.url() === `${base}/api/bots/${seed.meeting}/routines/${plan.id}/run`
        && response.request().method() === 'POST');
      await box.getByRole('button', { name: '现在运行一次', exact: true }).click();
      const response = await running;
      assert.equal(response.status(), 202);
      const admitted = await response.json();
      const task = await terminal(admitted.taskId);
      assert.equal(task.status, 'succeeded');
      assert.equal(task.botId, seed.meeting);
      assert.equal(task.routineExecution.routineId, plan.id);
      assert.equal(task.routineExecution.routineName, planName);
      assert.equal(task.routineExecution.manual, true);
      assert.equal(task.model.mode, 'simulation');
      await box.getByText('最近运行', { exact: true }).waitFor();
      await box.locator('.reply-state.succeeded').waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `${out}/run-now-plan-${name}-20261021.png`, animations: 'disabled' });
      const after = (await routines()).find(value => value.id === plan.id);
      assert.equal(after.lastTaskId, task.taskId);
      assert.deepEqual(after.schedule, before.schedule);
      assert.equal(after.revision, before.revision);
      const chat = await get(`/api/bots/${seed.meeting}/chat`);
      assert.equal(chat.tasks.length, tasksBefore + 1);
      assert.deepEqual(chat.messages.filter(message => message.taskId === task.taskId).map(message => message.role),
        ['user', 'assistant']);
      if (name === 'phone') await page.locator('.side-panel [aria-label="关闭面板"]').click();
      const message = page.locator(`#task-message-${task.taskId}-user`);
      const label = message.locator('.message-label');
      await label.waitFor({ timeout: 15_000 });
      assert((await label.innerText()).startsWith(`手动运行 · ${planName}`));
      const ranAt = await message.locator('.routine-execution', { hasText: '运行于' }).count();
      assert.equal(ranAt, 1);
      await label.scrollIntoViewIfNeeded();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: `${out}/run-now-chat-${name}-20261021.png`, animations: 'disabled' });
      const sameNextRun = after.nextRunAt === before.nextRunAt;
      results[name] = { initial, ranAt, sameNextRun, lastTaskId: Boolean(after.lastTaskId), overflow, errors,
        planId: plan.id, taskId: task.taskId, status: task.status, createStatus: created.status, runStatus: response.status() };
      if (!ranAt || !sameNextRun || !after.lastTaskId || overflow > 0 || errors.length) failures.push(name);
    } catch (error) {
      failures.push(name);
      results[name] = { errors, failure: error instanceof Error ? error.message : String(error) };
    } finally {
      await context?.close();
    }
  }
  assert.equal((await get('/api/status')).liveRequests, initialStatus.liveRequests);
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  try {
    await browser?.close();
  } catch (error) {
    failures.push(`Cleanup: ${String(error)}`);
  }
  writeFileSync(`${out}/run-now-e2e-20261021.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
}
console.log(JSON.stringify({ results, failures }));
process.exitCode = failures.length ? 1 : 0;
