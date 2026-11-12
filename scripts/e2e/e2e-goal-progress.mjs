// Real goal progress HTTP and Faux runtime; no real models, accounts or user data.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4511';
const report = { synthetic: true, checks: [], errors: [] };
const browser = await chromium.launch();
const sessions = [];
const read = async path => (await fetch(`${base}${path}`)).json();
async function openGoal(page, title) {
  if (!await page.locator('.rail-goals').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator('.rail-goals').click();
  await page.locator('.side-panel .result-open', { hasText: title }).click();
  await page.locator('.goal-runs').waitFor();
}
const settled = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function assertOpenedRecord(page, taskId, role) {
  const id = `task-message-${taskId}-${role}`;
  const message = page.locator(`#${id}`);
  await message.waitFor();
  await page.waitForFunction(id => document.activeElement?.id === id, id);
  const position = await message.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const box = node.closest('.messages').getBoundingClientRect();
    return { focused: document.activeElement === node, top: rect.top, bottom: rect.bottom,
      viewTop: Math.max(0, box.top), viewBottom: Math.min(innerHeight, box.bottom) };
  });
  assert.equal(position.focused, true, 'record navigation focuses the actual message');
  assert(position.top >= position.viewTop && position.top < position.viewBottom && position.bottom > position.viewTop,
    `record title must be in the viewport: ${JSON.stringify(position)}`);
}
try {
  for (const width of [1280, 1920, 375]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    await openGoal(page, seed.goalTitle);
    const recent = page.locator('.goal-runs');
    await recent.locator('.goal-run').first().waitFor();
    const expected = await read(`/api/goals/${seed.goalId}/progress`);
    assert.equal(await recent.locator('.goal-run').count(), expected.runs.length);
    assert.match(await recent.innerText(), /模拟运行/u);
    assert.match(await recent.innerText(), new RegExp(`目标第 ${seed.frozenRevision} 版`, 'u'));
    assert.match(await recent.innerText(), /文档修订/u);
    assert.match(await recent.innerText(), /失败/u);
    assert.match(await recent.innerText(), /已取消/u);
    assert.equal(await recent.getByRole('button', { name: '查看记录', exact: true }).count(), expected.runs.length);
    await page.screenshot({ path: join(out, `goal-progress-top-${width}.png`), animations: 'disabled' });
    await recent.scrollIntoViewIfNeeded();
    await settled(page);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: join(out, `goal-progress-${width}.png`), animations: 'disabled' });
    const first = expected.runs[0];
    await recent.getByRole('button', { name: '查看记录', exact: true }).first().focus();
    await page.keyboard.press('Enter');
    await assertOpenedRecord(page, first.taskId, 'assistant');
    assert.equal(await page.locator('.side-panel').count(), 0, 'reply opens in the existing chat');
    await openGoal(page, seed.goalTitle);
    await recent.locator('.goal-run').first().waitFor();
    const failed = expected.runs.find(run => run.status === 'failed');
    assert(failed, 'fixture includes a real failed admission');
    await recent.locator(`[data-task-id="${failed.taskId}"]`).getByRole('button', { name: '查看记录', exact: true }).click();
    await assertOpenedRecord(page, failed.taskId, 'user');
    assert.equal(await page.locator('.side-panel').count(), 0);
    assert.equal(await page.locator('.error-banner', { hasText: '没有找到' }).count(), 0);
    await openGoal(page, seed.goalTitle);
    await recent.locator('.goal-run').first().waitFor();
    await page.reload();
    await page.locator('#chat-composer').waitFor();
    await openGoal(page, seed.goalTitle);
    await recent.locator('.goal-run').first().waitFor();
    assert.equal(await recent.locator('.goal-run').count(), expected.runs.length, 'refresh reads the same frozen history');
    report.checks.push(`${width}: real frozen history, task states, simulation, explicit result and keyboard reply navigation`);

    await page.getByRole('button', { name: '返回目标', exact: true }).click();
    await page.locator('.side-panel .result-open', { hasText: seed.emptyGoalTitle }).click();
    await recent.getByText('尚无记录归属的运行；旧记录不推断。', { exact: true }).waitFor();
    assert.equal(await recent.locator('.goal-run').count(), 0);
    await recent.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `goal-progress-empty-${width}.png`), animations: 'disabled' });
    report.checks.push(`${width}: legacy work remains explicitly unknown rather than inferred from today's plan`);
    sessions.push({ width, context, page });
  }
  // All three visual references use the same records before these new runtime admissions.
  for (const { width, context, page } of sessions) {
    await page.getByRole('button', { name: '返回目标', exact: true }).click();
    await page.locator('.side-panel .result-open', { hasText: seed.goalTitle }).click();
    await page.locator('.goal-run').first().waitFor();
    const admittedResponse = await fetch(`${base}/api/bots/${seed.botId}/routines/${seed.routineId}/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: `progress-event-${width}` }),
    });
    assert.equal(admittedResponse.status, 202);
    const task = await admittedResponse.json();
    await page.waitForFunction(async id => (await (await fetch(`/api/tasks/${id}`)).json()).status === 'succeeded', task.taskId);
    await page.locator(`.goal-run[data-task-id="${task.taskId}"]`, { hasText: '已完成' }).waitFor();
    const current = await read(`/api/goals/${seed.goalId}/progress`);
    assert.equal(current.runs[0].taskId, task.taskId);
    await page.waitForFunction(count => document.querySelectorAll('.goal-runs .goal-run').length === count, current.runs.length);
    assert.equal((await read('/api/goals')).goals.find(item => item.goalId === seed.goalId).status, 'active');
    report.checks.push(`${width}: actual Faux admission updates the open goal by task events without completing the goal`);
    await context.close();
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser.close();
  await writeFile(join(out, 'goal-progress-e2e.json'), JSON.stringify(report, null, 2));
}
