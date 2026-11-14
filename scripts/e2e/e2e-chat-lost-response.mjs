import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// 一条带文件的消息已经发出、回应却丢了（刷新页面后）：再按发送不能再发一条没带文件的；
// 反过来，没送达就改写的那条之后也不能被发出。参数：种子 JSON、输出目录。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const DEADLINE_MS = 15_000;
const POLL_MS = 50;
mkdirSync(out, { recursive: true });

async function api(path) {
  const response = await fetch(base + path);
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
    captured = { requestId: body?.requestId, body, status, task };
    await route.abort(code);
  });
  return () => captured;
}

const failures = [];
const results = { synthetic: true, failures };
let browser;
let context;
try {
  assert.equal((await api('/api/status')).mode, 'simulation', 'Lost-response E2E must run in simulation mode');
  browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
  context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', error => failures.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  const msgUrl = `/api/bots/${seed.meeting}/messages`;
  const pendingKey = `dailybot.pending.${seed.meeting}`;
  const openMeeting = async () => {
    await page.locator(`.bot-item[data-bot-id="${seed.meeting}"]`).click();
    await page.locator('.bot-heading').filter({ hasText: '会议助手' }).waitFor();
    await page.locator('#chat-composer').waitFor();
    await page.waitForFunction(() => !document.querySelector('.library-context-line')?.textContent?.includes('正在读取'));
  };
  await openMeeting();

  const chatBefore = await api(`/api/bots/${seed.meeting}/chat`);
  const beforeTasks = chatBefore.tasks.length;
  const beforeMessageIds = new Set(chatBefore.messages.map(message => message.id));
  const attachRes = page.waitForResponse(
    res => res.url().endsWith(`/api/bots/${seed.meeting}/attachments`) && res.request().method() === 'POST',
  );
  await page.setInputFiles('input[aria-label="选择要添加的资料文件"]', {
    name: '纪要.txt', mimeType: 'text/plain', buffer: Buffer.from('校验码 LOST-1'),
  });
  const attachedRes = await attachRes;
  assert.equal(attachedRes.status(), 201);
  const attached = await attachedRes.json();
  await page.locator('.attachment-chips li', { hasText: '纪要.txt' }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.library-context-line')?.textContent?.includes('正在读取'));

  // The host admits the message, but its answer never reaches the page.
  const getLost = await abortNextPost(page, new RegExp(`${msgUrl}$`), true, 'connectionreset');
  const lostFailed = page.waitForEvent('requestfailed', req => req.url().endsWith(msgUrl) && req.method() === 'POST');
  await page.fill('#chat-composer', '按附件整理');
  await page.click('.composer-bottom > button');
  await lostFailed;
  await until(async () => !(await page.locator('#chat-composer').isDisabled()), 'lost response settles');
  const lost = getLost();
  assert.equal(lost?.status, 202);
  assert(lost?.requestId && lost?.task?.taskId, 'Lost send must capture admitted requestId and taskId');
  const pendingBefore = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), pendingKey);
  if (pendingBefore?.id !== lost.requestId) failures.push('丢回执后未冻结 requestId');

  await page.unrouteAll({ behavior: 'wait' });
  await page.reload();
  await openMeeting();
  const draft = await page.inputValue('#chat-composer');
  const pendingAfter = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), pendingKey);
  if (draft !== '按附件整理') failures.push(`刷新后草稿应保留为「按附件整理」，实际为「${draft}」`);
  if (pendingAfter?.id !== lost.requestId) failures.push('刷新后冻结的 requestId 丢失或变化');

  let postCountAfterReload = 0;
  const countPost = req => { if (req.url().endsWith(msgUrl) && req.method() === 'POST') postCountAfterReload++; };
  page.on('request', countPost);
  if (draft === '按附件整理') {
    const lookupWait = page.waitForResponse(res =>
      res.url().endsWith(`${msgUrl}/requests/${encodeURIComponent(lost.requestId)}`) && res.request().method() === 'GET');
    await page.click('.composer-bottom > button');
    const lookupRes = await lookupWait;
    assert.equal(lookupRes.status(), 200);
    assert.equal((await lookupRes.json()).taskId, lost.task.taskId);
    await until(async () => !(await page.locator('#chat-composer').isDisabled())
      && (await page.inputValue('#chat-composer')) === '', 'lookup clears draft');
  }
  page.off('request', countPost);

  const settledLost = await settle(lost.task.taskId);
  await page.locator(`#task-message-${lost.task.taskId}-user`).waitFor();
  if (settledLost.status === 'succeeded') await page.locator(`#task-message-${lost.task.taskId}-assistant`).waitFor();
  const chat = await api(`/api/bots/${seed.meeting}/chat`);
  const taskDetail = await api(`/api/tasks/${lost.task.taskId}`);
  const added = chat.tasks.length - beforeTasks;
  const addedUserMsgs = chat.messages.filter(message => !beforeMessageIds.has(message.id) && message.role === 'user');
  const sent = chat.tasks.filter(task => task.taskId === lost.task.taskId);
  const attNote = (taskDetail.libraryContext ?? []).find(note => note.attachment);
  Object.assign(results, {
    draftRestored: draft, requestId: lost.requestId, attachedId: attached.id,
    frozenAttachments: lost.body?.attachmentIds ?? [], postCountAfterReload, added,
    addedUserMessages: addedUserMsgs.length,
    files: sent.map(task => (task.libraryContext ?? []).filter(note => note.attachment).map(note => note.title)),
    snapshotContainsLost1: Boolean(attNote?.title === '纪要.txt' && attNote?.content?.includes('校验码 LOST-1')),
    notice: await page.locator('.error-banner, [role="alert"]').first().textContent().catch(() => ''),
  });
  if (postCountAfterReload !== 0) failures.push(`刷新后同请求不应再 POST，实际 ${postCountAfterReload} 次`);
  if (added !== 1 || addedUserMsgs.length !== 1) failures.push(`应只有一条 Task 和一条用户消息，实际 ${added}/${addedUserMsgs.length}`);
  if (sent.length !== 1 || results.files[0]?.[0] !== '纪要.txt' || !results.snapshotContainsLost1) {
    failures.push('那一条应带着纪要.txt 与 LOST-1 快照');
  }
  if (await page.inputValue('#chat-composer') !== '') failures.push('同一条已发出时，草稿应清空');
  if (await page.evaluate(key => localStorage.getItem(key), pendingKey) !== null) failures.push('确认后 pending 应清空');
  await page.screenshot({ path: join(out, 'chat-lost-response-1280.png') });

  // The other way round: the send never reached the host and the user rewrote it. The rewrite goes out; the abandoned
  // one never does.
  const beforeAbandonChat = await api(`/api/bots/${seed.meeting}/chat`);
  const beforeAbandonIds = new Set(beforeAbandonChat.tasks.map(task => task.taskId));
  const beforeAbandonMessageIds = new Set(beforeAbandonChat.messages.map(message => message.id));
  const getAbandoned = await abortNextPost(page, new RegExp(`${msgUrl}$`), false, 'internetdisconnected');
  const abandonedFailed = page.waitForEvent('requestfailed', req => req.url().endsWith(msgUrl) && req.method() === 'POST');
  await page.fill('#chat-composer', '明天提醒我开会');
  await page.click('.composer-bottom > button');
  await abandonedFailed;
  await until(async () => !(await page.locator('#chat-composer').isDisabled()), 'abandoned send settles');
  const abandoned = getAbandoned();
  assert(abandoned?.requestId, 'Abandoned send must carry a requestId');

  const lookup404 = page.waitForResponse(res =>
    res.url().endsWith(`${msgUrl}/requests/${encodeURIComponent(abandoned.requestId)}`) && res.request().method() === 'GET');
  const rewritePost = page.waitForResponse(res => res.url().endsWith(msgUrl) && res.request().method() === 'POST');
  await page.fill('#chat-composer', '后天提醒我开会');
  await page.click('.composer-bottom > button');
  assert.equal((await lookup404).status(), 404);
  const rewriteRes = await rewritePost;
  assert.equal(rewriteRes.status(), 202);
  const rewriteBody = rewriteRes.request().postDataJSON();
  const rewriteTask = await rewriteRes.json();
  if (!rewriteBody?.requestId || rewriteBody.requestId === abandoned.requestId) failures.push('改写后的请求应使用新 requestId');
  await until(async () => !(await page.locator('#chat-composer').isDisabled())
    && (await page.inputValue('#chat-composer')) === '', 'rewrite clears draft');
  await settle(rewriteTask.taskId);
  await page.locator(`#task-message-${rewriteTask.taskId}-user`).waitFor();

  const afterChat = await api(`/api/bots/${seed.meeting}/chat`);
  const afterTasks = afterChat.tasks.filter(task => !beforeAbandonIds.has(task.taskId));
  const afterUserMsgs = afterChat.messages.filter(message => !beforeAbandonMessageIds.has(message.id) && message.role === 'user');
  assert.deepEqual(afterTasks.map(task => task.taskId), [rewriteTask.taskId]);
  results.abandoned = {
    added: afterTasks.length, addedUserMessages: afterUserMsgs.length, prompts: afterTasks.map(task => task.prompt),
    abandonedRequestId: abandoned.requestId, rewriteRequestId: rewriteBody?.requestId,
  };
  if (results.abandoned.prompts.join() !== '后天提醒我开会' || afterUserMsgs.map(m => m.content).join() !== '后天提醒我开会') {
    failures.push(`放弃的那条不应发出：${results.abandoned.prompts.join('、')}`);
  }
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  for (const resource of [context, browser]) {
    try { await resource?.close(); }
    catch (error) { failures.push(`cleanup: ${error instanceof Error ? error.message : String(error)}`); }
  }
  writeFileSync(join(out, 'chat-lost-response-e2e.json'), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results, null, 2));
process.exitCode = failures.length ? 1 : 0;
