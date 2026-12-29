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
const session = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
const page = await session.newPage();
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
  await dialog.getByText(/原稿已完成/).waitFor();
  assert.equal(await dialog.locator('textarea').inputValue(), '只保留第一段');
  const initial = await chat();
  const reply = initial.messages.find(m => m.taskId === stale.taskId && m.role === 'assistant');
  assert(reply);
  const resume = button('从原稿继续');
  await resume.waitFor({ timeout: 3500 });
  assert.equal(await dialog.getByRole('button', { name: '应用修改', disabled: false }).count(), 0);
  await page.screenshot({ path: join(out, 'steer-finished.png') });
  // A second tab can fill the same local draft after the button appeared. Never overwrite that draft.
  const writer = await session.newPage();
  writer.setDefaultTimeout(12_000);
  await writer.goto(base);
  await writer.locator('.bot-heading').filter({ hasText: '会议助手' }).waitFor();
  await writer.locator('#chat-composer').fill('在另一个窗口输入的草稿');
  await resume.click();
  await dialog.getByText(/聊天草稿已变化/).waitFor();
  const stored = () => writer.evaluate(id => localStorage.getItem('dailybot.draft.' + id), seed.meeting);
  assert.equal(await stored(), '在另一个窗口输入的草稿');
  assert.equal(await dialog.locator('textarea').inputValue(), '只保留第一段');
  await writer.locator('#chat-composer').fill('');
  await writer.close();
  await resume.click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await compose.inputValue(), '只保留第一段');
  assert.equal((await chat()).tasks.length, initial.tasks.length);
  const revised = page.waitForRequest(req => req.url().endsWith(url + '/messages') && req.method() === 'POST');
  await page.locator('.composer-bottom > button').click();
  const revision = await revised;
  const body = revision.postDataJSON();
  assert.equal(body.content, '只保留第一段');
  if (body.revisionOf) {
    const results = await read(url + '/details');
    assert(results.deliverables.some(d => d.taskId === stale.taskId && d.id === body.revisionOf));
  } else assert.equal(body.quoteMessageId, reply.id);
  const sent = await revision.response();
  assert.equal(sent.status(), 202);
  await finished((await sent.json()).taskId);
  assert.equal((await chat()).tasks.some(t => t.steerFrom === stale.taskId), false);

  const occupied = await send('暂缓准备年度简报');
  await compose.fill('另一件事的原有草稿');
  await page.locator('.running-task-card').filter({ hasText: occupied.prompt }).getByRole('button', { name: '改这次' }).click();
  await dialog.locator('textarea').fill('补充进度');
  await release(occupied);
  await finished(occupied.taskId);
  await dialog.getByText(/原任务已结束或状态已变/).waitFor();
  assert.equal(await resume.count(), 0);
  assert.equal(await button('应用修改').isDisabled(), true);
  await button('取消').click();
  assert.equal(await compose.inputValue(), '另一件事的原有草稿');
  assert.equal((await chat()).tasks.some(t => t.steerFrom === occupied.taskId), false);

  // Two devices start editing the same revision. Hold both real POSTs until the second one also left its page.
  const racing = await send('暂缓整理两个窗口的例会');
  const peer = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  peer.on('pageerror', error => errors.push(error.message));
  peer.setDefaultTimeout(12_000);
  await peer.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', id);
  }, seed.meeting);
  await peer.goto(base);
  const windows = [page, peer];
  const drafts = ['只保留周四', '只保留周五'];
  const path = '/tasks/' + racing.taskId + '/steer';
  const barrier = Promise.withResolvers();
  let arrivals = 0;
  const responses = await Promise.all(windows.map(async (view, i) => {
    const card = view.locator('.running-task-card').filter({ hasText: racing.prompt });
    await card.getByRole('button', { name: '改这次' }).click();
    const modal = view.getByRole('dialog', { name: '改这次' });
    await modal.locator('textarea').fill(drafts[i]);
    await view.route('**' + path, async route => {
      if (++arrivals === windows.length) barrier.resolve();
      await barrier.promise;
      await route.continue();
    }, { times: 1 });
    const response = view.waitForResponse(r => r.url().endsWith(path));
    await modal.getByRole('button', { name: '应用修改' }).click();
    return response;
  }));
  const codes = responses.map(r => r.status());
  assert.deepEqual(codes.toSorted(), [202, 409]);
  const winner = codes.indexOf(202);
  const successor = await responses[winner].json();
  const conflict = windows[1 - winner].getByRole('dialog', { name: '改这次' });
  await conflict.getByText(/原任务已结束或状态已变/).waitFor();
  assert.equal(await conflict.locator('textarea').inputValue(), drafts[1 - winner]);
  await conflict.getByRole('button', { name: '取消' }).click();
  await release(racing);
  await finished(successor.taskId);
  for (const view of windows) await view.locator('#task-message-' + successor.taskId + '-assistant').waitFor();
  const records = await chat();
  assert.equal(records.tasks.filter(t => t.steerFrom === racing.taskId).length, 1);
  assert.equal(records.messages.filter(m => [racing.taskId, successor.taskId].includes(m.taskId) && m.role === 'assistant').length, 1);
  assert.equal(records.messages.find(m => m.taskId === successor.taskId && m.role === 'user').content, drafts[winner]);
  await peer.close();
  assert.deepEqual(errors, []);
  writeFileSync(join(out, 'steer.json'), JSON.stringify({ simulated: true, replies: replies.length, errors }));
} catch (error) {
  await page.screenshot({ path: join(out, 'failure.png') });
  throw error;
} finally {
  await browser.close();
}
