import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

// Goal pause -> manual run refused -> resume goal -> one real Faux run in the original chat.
// Seed: seed.mts + seed-goals.mts; arguments: final seed JSON, output directory. Use pnpm e2e.
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4510';
const browser = await chromium.launch();
const results = {};
const failures = [];
const RUN_WAIT_MS = 15_000;
const TASK_POLL_MS = 100;

async function api(path, body) {
  const response = await fetch(`${base}${path}`, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: HTTP ${response.status}`);
  return response.json();
}

async function goal() {
  return (await api('/api/goals')).goals.find(item => item.goalId === seed.goalId);
}

async function plan() {
  return (await api(`/api/bots/${seed.botId}/details`)).routines.find(item => item.id === seed.routineId);
}

async function finishedTask(taskId) {
  const deadline = Date.now() + RUN_WAIT_MS;
  while (Date.now() < deadline) {
    const task = await api(`/api/tasks/${taskId}`);
    if (['succeeded', 'failed', 'cancelled'].includes(task.status)) {
      assert.equal(task.status, 'succeeded', `Task ${taskId} ended as ${task.status}`);
      return task;
    }
    await new Promise(resolve => setTimeout(resolve, TASK_POLL_MS));
  }
  throw new Error(`Task ${taskId} did not finish within ${RUN_WAIT_MS} ms`);
}

async function openGoal(page, title) {
  const closePanel = page.locator('.side-panel [aria-label="关闭面板"]');
  if (await closePanel.isVisible()) await closePanel.click();
  if (!await page.locator('.rail-goals').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator('.rail-goals').click();
  await page.locator('.side-panel .result-open', { hasText: title }).click();
  await page.locator('.goal-actions').waitFor();
}

async function openPlanFromGoal(page, name) {
  const ownerName = await page.locator('.goal-page .goal-owner-name').innerText();
  await page.locator('.goal-page').getByRole('button', { name: `打开聊天：${ownerName}`, exact: true }).click();
  await page.waitForFunction(id =>
    document.querySelector('.sidebar .bot-item[aria-current="page"]')?.getAttribute('data-bot-id') === id, seed.botId);
  await page.locator('.bot-heading').click();
  await page.locator('.side-panel button.panel-row-main', { hasText: name }).click();
  await page.locator('.routine-last-run').waitFor();
}

try {
  const initial = await goal();
  await api(`/api/goals/${seed.goalId}/routines`, {
    routineId: seed.routineId, linked: true, expectedRevision: initial.revision,
  });
  const planName = (await plan()).name;
  for (const [width, height] of [[1280, 720], [1920, 1080], [375, 812]]) {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    await openGoal(page, initial.title);
    await page.locator('.goal-actions').getByRole('button', { name: '暂停', exact: true }).click();
    await page.locator('.goal-actions').getByRole('button', { name: '继续', exact: true }).waitFor();
    assert.equal((await goal()).status, 'paused');
    const held = await plan();
    assert.equal(held.paused, true);
    assert.equal(held.pausedByGoal, seed.goalId);
    const before = await api(`/api/bots/${seed.botId}/chat`);
    await openPlanFromGoal(page, planName);
    const refused = page.waitForResponse(response => response.url().endsWith(`/routines/${seed.routineId}/run`)
      && response.request().method() === 'POST');
    await page.locator('.routine-last-run').getByRole('button', { name: '现在运行一次' }).click();
    const rejection = await refused;
    assert.equal(rejection.status(), 409);
    assert.match((await rejection.json()).error, /这个计划随目标暂停/u);
    await page.locator('.details-error', { hasText: '这个计划随目标暂停' }).waitFor();
    const after = await api(`/api/bots/${seed.botId}/chat`);
    assert.deepEqual(after.tasks.map(task => task.taskId), before.tasks.map(task => task.taskId));
    assert.deepEqual(after.messages.map(message => message.id), before.messages.map(message => message.id));
    assert.deepEqual(await plan(), held);
    await page.screenshot({ path: `${out}/goal-hold-refused-${width}.png` });

    await openGoal(page, initial.title);
    await page.locator('.goal-actions').getByRole('button', { name: '继续', exact: true }).click();
    await page.locator('.goal-actions').getByRole('button', { name: '暂停', exact: true }).waitFor();
    assert.equal((await goal()).status, 'active');
    await openPlanFromGoal(page, planName);
    const resumed = await plan();
    const admitted = page.waitForResponse(response => response.url().endsWith(`/routines/${seed.routineId}/run`)
      && response.request().method() === 'POST');
    await page.locator('.routine-last-run').getByRole('button', { name: '现在运行一次' }).click();
    const response = await admitted;
    assert.equal(response.status(), 202);
    const task = await response.json();
    const final = await finishedTask(task.taskId);
    assert.equal(final.modelRoute?.candidates.length ?? 0, 0);
    assert.notEqual(final.model?.mode, 'chatgpt');
    assert.equal(final.routineExecution.routineId, seed.routineId);
    assert.equal(final.routineExecution.manual, true);
    assert.equal((await plan()).nextRunAt, resumed.nextRunAt);
    assert.equal((await plan()).lastTaskId, task.taskId);
    const finalChat = await api(`/api/bots/${seed.botId}/chat`);
    assert.equal(finalChat.tasks.length, before.tasks.length + 1, 'Exactly one task is admitted after goal resume');
    const replies = finalChat.messages.filter(message => message.taskId === task.taskId && message.role === 'assistant');
    assert.equal(replies.length, 1, 'The admitted task projects one assistant reply into its original chat');
    await page.locator('.side-panel [aria-label="关闭面板"]').click();
    const reply = page.locator(`#task-message-${task.taskId}-assistant`);
    await reply.waitFor();
    await reply.scrollIntoViewIfNeeded();
    const request = page.locator(`#task-message-${task.taskId}-user`);
    assert((await request.locator('.message-label').textContent()).startsWith(`手动运行 · ${planName}`));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert(overflow <= 0, `${width}: horizontal overflow ${overflow}`);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: `${out}/goal-hold-result-${width}.png` });
    results[width] = { rejectedStatus: rejection.status(), taskId: task.taskId, status: final.status, overflow, errors };
    await context.close();
  }
} catch (error) {
  failures.push(error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  await browser.close();
  writeFileSync(`${out}/goal-hold-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
}
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
