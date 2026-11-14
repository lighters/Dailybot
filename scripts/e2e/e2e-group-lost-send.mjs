import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// 群消息：没送达就改写的那条之后不能被发出；回应丢了的同一条再按发送只算一条。参数：种子 JSON、输出目录。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const DEADLINE_MS = 15_000;
const POLL_MS = 50;
mkdirSync(out, { recursive: true });

async function api(path, body) {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: HTTP ${response.status}`);
  return response.json();
}
async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise(resolveWait => setTimeout(resolveWait, POLL_MS));
  }
  throw new Error(`Timed out: ${label}`);
}
async function settle(taskId) {
  return until(async () => {
    const task = await api(`/api/tasks/${taskId}`);
    return ['queued', 'running'].includes(task.status) ? undefined : task;
  }, `settle:${taskId}`);
}
async function abortNextPost(page, pattern, forward, code) {
  let used = false;
  let captured;
  await page.route(pattern, async route => {
    if (route.request().method() !== 'POST' || used) return route.fallback();
    used = true;
    const body = route.request().postDataJSON();
    let status;
    let task;
    if (forward) {
      const response = await route.fetch();
      status = response.status();
      if (response.ok()) task = await response.json();
    }
    captured = { requestId: body?.requestId, status, task };
    await route.abort(code);
  });
  return () => captured;
}

const failures = [];
const results = { synthetic: true, failures };
let browser;
let context;
try {
  assert.equal((await api('/api/status')).mode, 'simulation', 'Group lost-send E2E must run in simulation mode');
  const group = await api('/api/groups', {
    requestId: `e2e-gls-${Date.now()}`, name: '送达验收组', memberBotIds: [seed.meeting],
  });
  const runs = async () => (await api(`/api/groups/${group.groupId}/runs`)).runs;
  const msgUrl = `/api/groups/${group.groupId}/messages`;
  const pendingKey = `dailybot.pending.group:${group.groupId}`;

  browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
  context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', error => failures.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  const openGroup = async () => {
    await page.click('.group-item[aria-label^="打开群聊 送达验收组"]');
    await page.locator('.group-conversation').waitFor();
    await page.locator('#chat-composer').waitFor();
  };
  await openGroup();

  // 1. Never reached the host, then rewritten: only the rewrite goes out.
  const getAbandoned = await abortNextPost(page, new RegExp(`${msgUrl}$`), false, 'internetdisconnected');
  const abandonedFailed = page.waitForEvent('requestfailed', req => req.url().endsWith(msgUrl) && req.method() === 'POST');
  await page.fill('#chat-composer', '明天开会');
  await page.click('.composer-bottom > button');
  await abandonedFailed;
  await page.locator('.error-banner').waitFor();
  await until(async () => !(await page.locator('#chat-composer').isDisabled()), 'abandoned group send settles');
  const abandoned = getAbandoned();
  assert(abandoned?.requestId, 'Abandoned group send must carry a requestId');
  const pendingAbandoned = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), pendingKey);
  if (pendingAbandoned?.requestId !== abandoned.requestId) failures.push('群未送达后未保留冻结 requestId');

  const lookup404 = page.waitForResponse(res =>
    res.url().endsWith(`${msgUrl}/requests/${encodeURIComponent(abandoned.requestId)}`) && res.request().method() === 'GET');
  const rewritePost = page.waitForResponse(res => res.url().endsWith(msgUrl) && res.request().method() === 'POST');
  await page.fill('#chat-composer', '后天开会');
  await page.click('.composer-bottom > button');
  assert.equal((await lookup404).status(), 404);
  const rewriteRes = await rewritePost;
  assert.equal(rewriteRes.status(), 202);
  const rewriteReq = rewriteRes.request().postDataJSON();
  const rewriteTask = await rewriteRes.json();
  if (!rewriteReq?.requestId || rewriteReq.requestId === abandoned.requestId) failures.push('群改写应使用新 requestId');
  await until(async () => !(await page.locator('#chat-composer').isDisabled())
    && (await page.inputValue('#chat-composer')) === '', 'group rewrite clears draft');
  await settle(rewriteTask.taskId);
  await page.locator('.group-conversation .messages').filter({ hasText: '后天开会' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.group-working'));

  const afterAbandonedRuns = await runs();
  const afterAbandonedMsgs = (await api(`/api/groups/${group.groupId}/chat`)).messages.filter(m => m.role === 'user');
  results.abandoned = afterAbandonedRuns.map(run => run.prompt);
  if (results.abandoned.join() !== '后天开会' || afterAbandonedMsgs.map(m => m.content).join() !== '后天开会') {
    failures.push(`放弃的那条不应发出：${results.abandoned.join('、')}`);
  }

  // 2. Got in, answer lost, page reloaded, same draft sent again: still one message.
  await page.unrouteAll({ behavior: 'wait' });
  const beforeLostIds = new Set((await runs()).map(run => run.taskId));
  const beforeMessageIds = new Set((await api(`/api/groups/${group.groupId}/chat`)).messages.map(message => message.id));
  const getLost = await abortNextPost(page, new RegExp(`${msgUrl}$`), true, 'connectionreset');
  const lostFailed = page.waitForEvent('requestfailed', req => req.url().endsWith(msgUrl) && req.method() === 'POST');
  await page.fill('#chat-composer', '整理纪要');
  await page.click('.composer-bottom > button');
  await lostFailed;
  await page.locator('.error-banner').waitFor();
  await until(async () => !(await page.locator('#chat-composer').isDisabled()), 'lost group send settles');
  const lost = getLost();
  assert.equal(lost?.status, 202);
  assert(lost?.requestId && lost?.task?.taskId, 'Group lost send must capture admitted requestId and taskId');

  await page.unrouteAll({ behavior: 'wait' });
  await page.reload();
  await openGroup();
  const draftAfter = await page.inputValue('#chat-composer');
  const pendingAfter = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), pendingKey);
  if (draftAfter !== '整理纪要') failures.push(`刷新后草稿应保留为「整理纪要」，实际为「${draftAfter}」`);
  if (pendingAfter?.requestId !== lost.requestId) failures.push('刷新后未保留冻结的 requestId');

  await settle(lost.task.taskId);
  await page.waitForFunction(() => !document.querySelector('.group-working'));
  let retryRequestId;
  let retryTaskId;
  if (draftAfter === '整理纪要') {
    await until(async () => !(await page.locator('.composer-bottom > button').isDisabled()), 'group send button ready');
    const retryPost = page.waitForResponse(res => res.url().endsWith(msgUrl) && res.request().method() === 'POST');
    await page.click('.composer-bottom > button');
    const retryRes = await retryPost;
    assert.equal(retryRes.status(), 202);
    retryRequestId = retryRes.request().postDataJSON()?.requestId;
    retryTaskId = (await retryRes.json()).taskId;
    if (retryRequestId !== lost.requestId) failures.push(`重发 requestId 未冻结：${retryRequestId} !== ${lost.requestId}`);
    if (retryTaskId !== lost.task.taskId) failures.push(`重发应返回原 taskId：${retryTaskId} !== ${lost.task.taskId}`);
    await until(async () => !(await page.locator('#chat-composer').isDisabled())
      && (await page.inputValue('#chat-composer')) === '', 'group retry clears draft');
  }

  const afterLostRuns = await runs();
  const addedLostRuns = afterLostRuns.filter(run => !beforeLostIds.has(run.taskId));
  const addedLostMsgs = (await api(`/api/groups/${group.groupId}/chat`)).messages
    .filter(message => !beforeMessageIds.has(message.id) && message.role === 'user');
  assert.deepEqual(addedLostRuns.map(run => run.taskId), [lost.task.taskId]);
  assert.deepEqual(addedLostRuns.map(run => run.prompt), ['整理纪要']);
  assert.deepEqual(addedLostMsgs.map(message => message.content), ['整理纪要']);
  Object.assign(results, {
    lost: afterLostRuns.map(run => run.prompt), lostRequestId: lost.requestId, retryRequestId,
    lostTaskId: lost.task.taskId, retryTaskId, addedRuns: addedLostRuns.length,
    addedUserMessages: addedLostMsgs.length, draftRestored: draftAfter,
  });
  if (addedLostRuns.length !== 1 || addedLostMsgs.length !== 1 || results.lost.filter(p => p === '整理纪要').length !== 1) {
    failures.push(`同一条应只有一次：${results.lost.join('、')}`);
  }
  if (await page.evaluate(key => localStorage.getItem(key), pendingKey) !== null) failures.push('确认发出后 pending 应清空');
  await page.locator('.group-conversation .messages').filter({ hasText: '整理纪要' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.group-working'));
  await page.screenshot({ path: join(out, 'group-lost-send-1280.png') });
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  for (const resource of [context, browser]) {
    try { await resource?.close(); }
    catch (error) { failures.push(`cleanup: ${error instanceof Error ? error.message : String(error)}`); }
  }
  writeFileSync(join(out, 'group-lost-send-e2e.json'), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results, null, 2));
process.exitCode = failures.length ? 1 : 0;
