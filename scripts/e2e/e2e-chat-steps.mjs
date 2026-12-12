import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication } from '../../dist/server/app/bootstrap.js';
import { createHttpServer } from '../../dist/server/api/routes.js';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const dataDir = await mkdtemp(join(tmpdir(), 'dailybot-chat-steps-'));
const report = { errors: [] };
const tool = Promise.withResolvers();
const publish = Promise.withResolvers(), finalChat = Promise.withResolvers();
let streamedTaskId;
let browser, app, server;
async function openPage() {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.clock.install();
  return page;
}
const rendered = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function holdSteps(page) {
  const captured = Promise.withResolvers(), released = Promise.withResolvers();
  await page.route(/\/steps\?/u, async route => {
    const response = await route.fetch();
    captured.resolve({ request: route.request(), response: await response.json() });
    await released.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  return { captured: captured.promise, release: released.resolve };
}

try {
  app = await openApplication({
    dataDir, testSimulation: true, delayMs: 1,
    testHooks: { onToolStart: () => tool.promise, beforeProjection: id => id === streamedTaskId ? publish.promise : undefined },
  });
  assert.equal(app.models.availability().mode, 'simulation');
  const main = app.bots.list().find(bot => bot.isMain);
  const other = app.bots.create({ name: '第二位助手', purpose: '合成验收' }, 'other').bot;
  app.library.import(main.botId, { fileName: '重试资料.txt', content: '合成资料', requestId: 'library' });
  server = await createHttpServer(app);
  const base = await server.listen({ host: '127.0.0.1', port: 0 });
  browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
  // A sidebar update can finish before the first model status. It still has to open a conversation on a fresh device.
  {
    const page = await openPage();
    const captured = Promise.withResolvers(), release = Promise.withResolvers();
    const reads = { status: 0, chat: 0, details: 0, capabilities: 0, attachments: 0 };
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/devices/status') return;
      const key = path.split('/').at(-1);
      if (Object.hasOwn(reads, key)) reads[key]++;
    });
    await page.route('**/api/status', async route => {
      const response = await route.fetch();
      captured.resolve();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    const first = page.waitForResponse('**/api/bots');
    const connected = page.waitForResponse(response => new URL(response.url()).pathname === '/api/events');
    await page.goto(base);
    await Promise.all([first, connected, captured.promise]);
    const sidebar = page.waitForResponse('**/api/bots');
    app.store.appendEvent({ type: 'notification.updated', botId: other.botId, data: {} });
    await (await sidebar).finished();
    await page.locator('[data-bot-id="' + other.botId + '"]').waitFor({ state: 'attached' });
    const status = page.waitForResponse('**/api/status');
    release.resolve();
    await (await status).finished();
    await page.locator('.simulation-strip').waitFor();
    await page.locator('.bot-heading', { hasText: main.name }).waitFor();
    await page.locator('.library-context-line', { hasText: '重试资料.txt' }).waitFor();
    report.initialReads = reads;
    assert.deepEqual(reads, { status: 1, chat: 1, details: 1, capabilities: 1, attachments: 1 });
    report.firstSelection = await page.evaluate(() => localStorage.getItem('dailybot.selected'));
    assert.equal(report.firstSelection, main.botId);
    await page.close();
  }
  // Fail the sole context read. No task, tab switch or additional change rescues the preview.
  {
    const page = await openPage();
    await page.addInitScript(id => localStorage.setItem('dailybot.selected', id), main.botId);
    await page.route('**/details', route => route.fulfill({ status: 503, json: { error: '合成短时故障' } }), { times: 1 });
    const connected = page.waitForResponse(response => new URL(response.url()).pathname === '/api/events');
    await page.goto(base);
    await connected;
    await page.locator('.error-banner', { hasText: '资料刷新失败' }).waitFor();
    const poll = page.waitForResponse('**/chat');
    await page.clock.fastForward(31_000);
    await (await poll).finished();
    await page.locator('.library-context-line', { hasText: '重试资料.txt' }).waitFor();
    report.contextErrorsAfterRetry = await page.locator('.error-banner').count();
    assert.equal(report.contextErrorsAfterRetry, 0);
    await page.close();
  }
  // Older replies and a real running Faux tool all predate the initial cursor.
  const history = [];
  for (let i = 0; i < 105; i++) {
    const { taskId, createdAt } = app.tasks.send(main.botId, '合成请求' + i, 'history-' + i);
    app.store.put('task-step', taskId + ':read', {
      taskId, toolName: 'simulate_work', toolCallId: 'read', label: '历史步骤' + i,
      status: 'succeeded', startedAt: createdAt, finishedAt: createdAt,
    });
    app.tasks.finish(taskId, 'succeeded', '合成回复' + i);
    history.push(taskId);
  }
  // On a return visit, the stored selection can load the chat and steps before the first global list is ready.
  {
    const page = await openPage();
    await page.addInitScript(id => localStorage.setItem('dailybot.selected', id), main.botId);
    const release = Promise.withResolvers();
    await page.route('**/api/goals', async route => {
      const response = await route.fetch();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    const steps = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/steps'));
    await page.goto(base);
    await (await steps).finished();
    await rendered(page);
    assert.equal(await page.locator('.messages .message').count(), 0);
    release.resolve();
    const last = page.locator('#task-message-' + history.at(-1) + '-assistant');
    await last.locator('.task-steps-summary').waitFor();
    await rendered(page);
    const box = page.locator('.messages');
    report.gapWhenListsArrive = await box.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight);
    assert(report.gapWhenListsArrive <= 1, 'Open the latest reply even when the assistant list arrives last');
    // Updating the same list while reading earlier messages must not bring the reader back to the bottom.
    await box.evaluate(node => node.scrollTo({ top: 0, behavior: 'instant' }));
    await rendered(page);
    const refresh = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/chat'));
    await page.clock.fastForward(31_000);
    await (await refresh).finished();
    await rendered(page);
    assert.equal(await box.evaluate(node => node.scrollTop), 0);
    await page.close();
  }
  // A page with reply-only tasks crosses the encoded query length bound.
  const original = app.tasks.get(history[0]);
  const otherTaskId = randomUUID();
  app.store.transaction(() => {
    for (let i = 0; i < 170; i++) {
      const taskId = i ? randomUUID() : otherTaskId;
      app.store.put('task', taskId, { ...original, taskId, runId: taskId, botId: other.botId, botSnapshot: other });
      app.store.message(other.botId, 'assistant', '合成补发回复' + i, taskId);
      app.store.put('task-step', taskId + ':read', {
        taskId, toolName: 'simulate_work', toolCallId: 'read', label: '另一位助手的步骤' + i,
        status: 'succeeded', startedAt: original.createdAt, finishedAt: original.createdAt,
      });
    }
  });
  const running = app.tasks.send(main.botId, '处理合成样本', 'running');
  streamedTaskId = running.taskId;
  const deadline = Date.now() + 10_000;
  while (!app.tasks.steps(running.taskId).some(step => step.status === 'running')) {
    assert(Date.now() < deadline, 'The Faux tool must be running before opening the chat');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  const page = await openPage();
  const stepRequests = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('/steps')) stepRequests.push(url);
  });
  const initial = await holdSteps(page);
  await page.goto(base);
  await initial.captured;
  await page.locator('.history-more').waitFor();
  assert.equal(await page.locator('.messages .message').count(), 200);
  assert.equal(await page.locator('.task-steps-timeline').count(), 0);
  initial.release();
  await page.locator('.task-steps-timeline .step-dot.running').waitFor({ state: 'attached' });
  report.firstPageSteps = await page.locator('.task-steps-timeline').count();
  report.stepRequests = stepRequests.length;
  assert.equal(report.firstPageSteps, 101);
  assert.equal(report.stepRequests, 1);
  await page.locator('.history-more').click();
  await page.locator('.history-notice').waitFor({ state: 'detached' });
  await page.locator('#task-message-' + history[0] + '-assistant .task-steps-timeline').waitFor({ state: 'attached' });
  report.expandedPageSteps = await page.locator('.task-steps-timeline').count();
  assert.equal(report.expandedPageSteps, 106);
  assert.equal(stepRequests.length, 2);

  // A step carries no botId. Keep the sidebar current without downloading expanded history for each tool call.
  const reads = [];
  const track = request => {
    const url = new URL(request.url());
    if (/\/(chat|steps|details|attachments|capabilities)$/u.test(url.pathname)) reads.push(url);
  };
  page.on('request', track);
  async function updateSteps(taskId, prefix, full = false) {
    const step = app.tasks.steps(taskId)[0];
    const sidebar = page.waitForResponse('**/api/bots');
    app.store.transaction(() => {
      for (let i = 0; i < 20; i++) app.store.put('task-step', taskId + ':read', { ...step, label: prefix + i });
      if (full) app.store.put('task', taskId, app.tasks.get(taskId));
    });
    await (await sidebar).finished();
    await rendered(page);
  }
  await updateSteps(otherTaskId, '后台步骤');
  assert.deepEqual(reads, []);
  await updateSteps(history[0], '历史步骤校对');
  await page.locator('.step-label', { hasText: '历史步骤校对19' }).waitFor({ state: 'attached' });
  assert.equal(reads.length, 1);
  assert(reads[0].pathname.endsWith('/steps'));
  assert.deepEqual(reads[0].searchParams.getAll('taskId'), [history[0]]);
  await updateSteps(history[1], '历史步骤完成', true);
  await page.locator('.step-label', { hasText: '历史步骤完成19' }).waitFor({ state: 'attached' });
  assert.equal(reads.filter(url => url.pathname.endsWith('/chat')).length, 1);
  assert.equal(reads.filter(url => url.pathname.endsWith('/details')).length, 1);

  // A missing snapshot must be retried even when only tool progress follows it.
  const reply = app.tasks.chatPage(main.botId, 300).find(message => message.taskId === history[2] && message.role === 'assistant');
  await page.route('**/chat*', route => route.fulfill({ status: 503, json: { error: '合成聊天刷新故障' } }), { times: 1 });
  app.tasks.react(main.botId, reply.id, '👍');
  await page.locator('.error-banner', { hasText: '合成聊天刷新故障' }).waitFor();
  reads.length = 0;
  await updateSteps(history[2], '历史步骤恢复');
  assert.equal(reads.filter(url => url.pathname.endsWith('/chat')).length, 1, 'Retry missed chat snapshot on the next step');
  await page.locator('#task-message-' + history[2] + '-assistant .message-reaction', { hasText: '👍' }).waitFor({ state: 'attached' });
  page.off('request', track);

  // An older poll may finish after the completion event. Its running snapshot must not overwrite the final timeline.
  const old = await holdSteps(page);
  await page.clock.fastForward(31_000);
  const { request, response } = await old.captured;
  assert.deepEqual(response.steps.map(step => step.status), ['running']);
  tool.resolve();
  // The event stream announces success before the chat read brings back the saved response.
  const stream = page.locator('.streaming-message .message-body');
  await stream.waitFor();
  const preview = await stream.innerText();
  assert(preview.trim());
  const captured = Promise.withResolvers();
  await page.route('**/api/bots/' + main.botId + '/chat*', async route => {
    const snapshot = await route.fetch();
    const { messages } = await snapshot.json();
    if (messages.some(message => message.taskId === running.taskId && message.role === 'assistant')) {
      captured.resolve();
      await finalChat.promise;
    }
    await route.fulfill({ response: snapshot });
  });
  publish.resolve();
  await app.waitForTask(running.taskId);
  await captured.promise;
  await rendered(page);
  assert.equal(await stream.count(), 1, 'The streamed reply vanished while the saved reply was loading');
  assert.equal(await stream.innerText(), preview);
  finalChat.resolve();
  const finished = page.locator('#task-message-' + running.taskId + '-assistant .task-steps-timeline');
  await finished.locator('.step-dot.succeeded').waitFor({ state: 'attached' });
  assert.equal(await stream.count(), 0);
  const arrived = page.waitForResponse(item => item.request() === request);
  old.release();
  await (await arrived).finished();
  await rendered(page);
  assert.equal(await finished.locator('.step-dot.running').count(), 0);
  assert.equal(await finished.locator('.step-dot.succeeded').count(), 1);

  // Switch conversations and lose one chunk. Only the missing timelines should retry on the next safety poll.
  const before = stepRequests.length;
  await page.route(/\/steps\?/u, route => route.fulfill({ status: 503, json: { error: '短时故障' } }), { times: 1 });
  await page.locator('[data-bot-id="' + other.botId + '"]').click();
  await page.locator('.bot-heading', { hasText: other.name }).waitFor();
  await page.locator('.task-steps-timeline').first().waitFor();
  assert.equal(stepRequests.length - before, 2);
  assert.equal(await page.locator('.step-label', { hasText: '历史步骤' }).count(), 0);
  await page.clock.fastForward(31_000);
  await page.waitForFunction(() => document.querySelectorAll('.task-steps-timeline').length === 170);
  const chunks = stepRequests.slice(before);
  report.chunks = chunks.map(url => url.searchParams.getAll('taskId').length);
  assert.equal(chunks.length, 3);
  assert(chunks.every(url => url.href.length < 8192));
  assert.equal(report.chunks[0] + report.chunks[1], 170);
  assert.equal(chunks[2].search, chunks[0].search);
  assert.deepEqual(report.errors, []);
  console.log(JSON.stringify(report));
} finally {
  tool.resolve();
  publish.resolve();
  finalChat.resolve();
  await browser?.close();
  await server?.close();
  await app?.close();
  await rm(dataDir, { recursive: true, force: true });
  await writeFile(join(process.argv[2], 'chat-steps.json'), JSON.stringify(report, null, 2));
}
