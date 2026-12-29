import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const url = '/api/bots/' + seed.meeting;
const errors = [];
mkdirSync(out, { recursive: true });
async function read(path, method = 'GET') {
  const response = await fetch(base + path, { method });
  assert(response.ok, path + ' ' + response.status);
  return response.json();
}
async function until(query) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const value = await query();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Condition did not settle: ' + query);
}
const release = async task => assert.equal((await read('/__e2e/release/' + task.taskId, 'POST')).released, true);
const chat = () => read(url + '/chat');
const finished = id => until(async () => (await read('/api/tasks/' + id)).status === 'succeeded');
assert.equal((await read('/api/status')).mode, 'simulation');
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
const compose = page.locator('#chat-composer');
const button = name => page.getByRole('button', { name, exact: true });
const send = async text => {
  const admitted = page.waitForResponse(res => res.url().endsWith(url + '/messages') && res.request().method() === 'POST');
  await compose.fill(text);
  await page.locator('.composer-bottom > button').click();
  const task = await (await admitted).json();
  assert(task.taskId);
  if (text.startsWith('暂缓')) await until(async () => (await read('/__e2e/held')).includes(task.taskId));
  return task;
};
try {
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12_000);
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.locator('.bot-item[data-bot-id="' + seed.meeting + '"]').click();
  await page.locator('.bot-heading').filter({ hasText: '会议助手' }).waitFor();
  const before = await chat();
  const first = await send('暂缓交付，项目例会安排写成一句，日期为周三');
  await page.getByText('新消息会另开任务，可能先完成。').waitFor();
  await button('另开一件').click();
  assert.equal(await compose.evaluate(node => node === document.activeElement), true);
  const other = await send('单独整理另一份计划');
  await finished(other.taskId);
  assert.equal((await read('/api/tasks/' + first.taskId)).status, 'running');
  await compose.fill('先留着这份草稿');
  await page.locator('.running-task-card').filter({ hasText: first.prompt }).getByRole('button', { name: '改这次' }).click();
  const dialog = page.getByRole('dialog', { name: '改这次' });
  await dialog.getByText(first.prompt).waitFor();
  await dialog.locator('textarea').fill('改成周四，只保留日期');
  await page.screenshot({ path: join(out, 'steer-desktop.png') });
  await page.setViewportSize({ width: 375, height: 760 });
  await page.screenshot({ path: join(out, 'steer-mobile.png') });
  assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  let accepted;
  await page.route('**/tasks/*/steer', async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 202);
    accepted = await response.json();
    await route.abort('connectionreset');
  }, { times: 1 });
  await button('应用修改').click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText('已收到修改，正在停止原任务', { exact: true }).first().waitFor();
  assert.equal(accepted.steerFrom, first.taskId);
  assert.equal(accepted.revision, 2);
  assert.equal(await compose.inputValue(), '先留着这份草稿');
  await page.reload();
  await page.getByText('已收到修改，正在停止原任务', { exact: true }).first().waitFor();
  await release(first);
  await finished(accepted.taskId);
  await page.locator('#task-message-' + accepted.taskId + '-assistant').waitFor();
  const after = await chat();
  const added = after.tasks.filter(t => !before.tasks.some(prev => prev.taskId === t.taskId));
  assert.equal(added.length, 3);
  assert.equal(added.filter(t => t.steerFrom === first.taskId).length, 1);
  const replies = after.messages.filter(m => m.role === 'assistant' && added.some(t => t.taskId === m.taskId));
  assert.deepEqual(replies.map(m => m.taskId), [other.taskId, accepted.taskId]);
  assert.equal(await page.locator('#task-message-' + first.taskId + '-assistant').count(), 0);
  await page.screenshot({ path: join(out, 'steer-result.png') });

  // The first run can finish in another window while the correction dialog is still open.
  const stale = await send('暂缓整理月报');
  await page.locator('.running-task-card').filter({ hasText: stale.prompt }).getByRole('button', { name: '改这次' }).click();
  await dialog.locator('textarea').fill('只保留第一段');
  await release(stale);
  await finished(stale.taskId);
  await dialog.getByText(/原任务已结束或状态已变/).waitFor();
  assert.equal(await dialog.locator('textarea').inputValue(), '只保留第一段');
  assert.equal(await button('应用修改').isDisabled(), true);
  await button('取消').click();
  assert.equal((await chat()).tasks.some(t => t.steerFrom === stale.taskId), false);
  assert.deepEqual(errors, []);
  writeFileSync(join(out, 'steer.json'), JSON.stringify({ simulated: true, replies: replies.length, errors }));
} catch (error) {
  await page.screenshot({ path: join(out, 'failure.png') });
  throw error;
} finally {
  await browser.close();
}
