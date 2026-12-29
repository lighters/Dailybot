import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { api, button, capture, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const chat = () => api('/api/bots/' + main.botId + '/chat');
const task = id => api('/api/tasks/' + id);
const calls = () => api('/__e2e/calls');
const release = async id => assert((await api('/__e2e/release/' + id, 'POST', {})).released);
async function until(check) {
  const deadline = Date.now() + 8000;
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error('Expected task state did not arrive');
    await delay(25);
  }
}
const held = id => until(async () => (await api('/__e2e/held')).includes(id));
const cancelled = (id, pending) => until(async () => {
  const value = await task(id);
  return value.status === 'cancelled' && value.cancellationPending === pending;
});
const message = (page, id) => page.locator('#task-message-' + id + '-user');
const card = (where, name) => where.getByRole('region', { name: '交给 ' + name + ' 的协作任务' });

async function send(page, prompt) {
  await page.locator('#chat-composer').fill(prompt);
  const posted = page.waitForResponse(response =>
    response.url().endsWith('/api/bots/' + main.botId + '/messages') && response.request().method() === 'POST');
  await button(page, '发送消息').click();
  const { taskId } = await (await posted).json();
  assert(taskId);
  await message(page, taskId).waitFor();
  return taskId;
}

async function inspect(page, name) {
  await capture(page, name);
  const clipped = await page.locator('.delegation-card,.delegation-actions').evaluateAll(cards =>
    cards.filter(card => card.scrollWidth > card.clientWidth + 1).map(card => card.className));
  assert.deepEqual(clipped, []);
}

async function specialist(page) {
  const parent = await send(page, [
    '让会议助手整理本周纪要，再让核对助手核对其中的风险',
    '重点检查每项任务是否有明确负责人，交付日期究竟是会议达成的决定还是此前的初步设想',
    '标出哪些事项缺少原始记录或得到两种不同说法，注明需要哪些材料才能判断',
    '按项目列出待确认的依赖，区分需要客户答复的事项和团队内部可以自行推进的事项',
    '对已经确定的决定，逐项说明适用范围和影响，对未决定的事项列出后续跟进人',
    '如果会议没有提到期限就写待核，不要从其他会议推断，最后给一段用于同步进度的短说明',
    '所有结论保留原话出处，会议不存在的内容不要补写',
  ].join('，'));
  const row = message(page, parent);
  const first = card(row, '会议助手');
  const stop = button(first, '仅停止「会议助手」');
  await stop.waitFor();
  await row.getByText(/核对助手 · 等前面的助手完成/u).waitFor();
  const children = () => chat().then(data => data.delegatedTasks.filter(child => child.parentTaskId === parent));
  const [meeting] = await children();
  await held(meeting.taskId);
  assert.equal(meeting.capabilities.web, false);
  assert.equal(meeting.connectorGrants, undefined);
  assert.equal((await children()).length, 1);
  await page.reload();
  await stop.waitFor();
  await inspect(page, 'waiting');

  const other = await send(page, '这是一件独立的事，请先回复。');
  await page.locator('#task-message-' + other + '-assistant').waitFor();
  assert.equal((await task(other)).status, 'succeeded');
  assert.equal((await task(parent)).status, 'running');
  assert.equal((await task(meeting.taskId)).status, 'running');
  await inspect(page, 'other');

  await stop.click();
  await cancelled(meeting.taskId, true);
  await release(meeting.taskId);
  await cancelled(meeting.taskId, false);
  const second = card(row, '核对助手');
  await button(second, '仅停止「核对助手」').waitFor();
  await first.getByText(/此项已停止/u).waitFor();
  const review = (await children())[1];
  await held(review.taskId);
  await second.getByText(/正在处理/u).waitFor();
  assert.equal(review.priorDelegations[0].status, 'cancelled');
  assert.equal(review.priorDelegations[0].response, undefined);
  await inspect(page, 'next');
  await release(review.taskId);
  await page.locator('#task-message-' + parent + '-assistant').waitFor();
  await second.getByText(/会议助手未完成/u).waitFor();
  assert.equal(await second.locator('a').first().getAttribute('href'), 'https://example.org/review');
  assert.equal((await task(meeting.taskId)).response, undefined);
  assert.equal((await task(other)).status, 'succeeded');
  assert.equal((await children())[1].response, undefined);
  const usage = (await calls()).filter(call => call.id === parent || call.parent === parent);
  assert.equal(usage.length, 3);
  assert(usage.every(call => call.max === 5));
  assert(usage.reduce((n, call) => n + call.count, 0) <= usage[0].max);
  let reads = 0;
  page.on('request', request => {
    if (request.url().endsWith('/delegations/' + review.taskId + '/result')) reads++;
  });
  const show = second.locator('summary');
  await show.scrollIntoViewIfNeeded();
  await inspect(page, 'report');
  await show.click();
  await second.getByText(/未调用真实模型或外部工具/u).waitFor();
  await show.click();
  await show.click();
  assert.equal(reads, 1);
  assert.deepEqual((await calls()).filter(call => call.id === parent || call.parent === parent), usage);
}

async function whole(page) {
  const parent = await send(page, '让会议助手整理明天的纪要，再让核对助手核对信息');
  const row = message(page, parent);
  await button(card(row, '会议助手'), '仅停止「会议助手」').waitFor();
  const child = (await task(parent)).delegations[0].childTaskId;
  await held(child);
  const stop = button(row, '停止整项任务');
  await stop.scrollIntoViewIfNeeded();
  await inspect(page, 'whole-phone');
  await stop.click();
  await cancelled(child, true);
  await cancelled(parent, true);
  await release(child);
  await cancelled(parent, false);
  await cancelled(child, false);
  await row.getByText(/没有开始：核对助手/u).waitFor();
  await page.reload();
  await row.getByText(/没有开始：核对助手/u).waitFor();
  assert.equal((await task(parent)).delegations.length, 1);
  assert.equal((await task(child)).response, undefined);
  assert.equal(await page.locator('#task-message-' + parent + '-assistant').count(), 0);
  await inspect(page, 'stopped-phone');
}

await runBrowser([
  ['specialist', 1280, 800, 'light', specialist],
  ['whole', 375, 812, 'dark', whole],
]);
