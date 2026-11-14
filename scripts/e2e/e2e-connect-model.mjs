// Product HTTP, storage, verification and task runtime are real; connect-model-host.mts supplies synthetic Pi providers.
// Usage: pnpm e2e e2e-connect-model.mjs --keep
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE;
const playwrightPkg = process.env.DAILYBOT_E2E_PLAYWRIGHT || 'playwright-core';
const executablePath = process.env.DAILYBOT_E2E_CHROME || undefined;
if (!out || !base) throw new Error('Expected output directory and host environment');
mkdirSync(out, { recursive: true });
const require = createRequire(import.meta.url);
const { chromium } = require(playwrightPkg);

const DEADLINE_MS = 15000;
const POLL_MS = 25;

function check(condition, label) {
  if (!condition) throw new Error(label);
  console.log(`PASS: ${label}`);
}

async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (!await read()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await new Promise(accept => setTimeout(accept, POLL_MS));
  }
}

async function json(path, body, method = 'POST') {
  const response = await fetch(`${base}${path}`, body === undefined ? { method: 'GET' } : {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${path}`);
  return response.json();
}

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  const messagePosts = [];
  const retries = [];
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    if (/\/api\/bots\/[^/]+\/messages(\?|$)/u.test(request.url())) messagePosts.push(request.postDataJSON());
    if (request.url().includes('/retry-simulation')) retries.push(request.postDataJSON());
  });

  await page.goto(base);
  await page.locator('.welcome.welcome-onboarding').waitFor();
  check((await page.locator('.simulation-strip').count()) === 0, 'unconfigured host has no simulation strip');
  await page.getByRole('button', { name: '连接模型服务', exact: true }).click();
  await page.locator('#settings-section-title', { hasText: /^模型服务$/u }).waitFor();
  check((await page.locator('.connect-model-dialog').count()) === 0, 'connect uses Settings dialog');

  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('#settings-section-title', { hasText: /^添加模型服务$/u }).waitFor();
  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 667 : 800 });
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}: no horizontal overflow`);
    await page.screenshot({ path: join(out, `connect-empty-${width}.png`) });
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.getByText('填写 API key', { exact: true }).click();
  const input = page.locator('.api-key-form input');
  for (const key of ['synthetic-invalid-401', 'synthetic-quota-402', 'synthetic-network']) {
    await input.fill(key);
    await page.getByRole('button', { name: '连接并验证', exact: true }).click();
    await page.locator('.settings-pane [role=alert]').waitFor();
    check((await input.inputValue()) === key, `${key}: failed verification retains typed input`);
    const status = await json('/api/status');
    const models = await json('/api/models');
    check(status.mode === 'unconfigured', `${key}: failure keeps unconfigured mode`);
    check(
      models.connections.find(connection => connection.providerId === 'deepseek')?.status === 'disconnected',
      `${key}: candidate key is not stored`,
    );
    check((await json('/__e2e/state')).liveCalls === 0, `${key}: verification does not use task request budget`);
    check(!(await page.textContent('body'))?.includes('upstream secret'), `${key}: upstream error body stays hidden`);
  }

  await page.locator('.settings-close').click();
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });

  // Unconfigured composer send opens Settings without creating a POST, then explicit connect returns to draft with 0 auto-POST.
  const firstPrompt = '帮我整理今天的三件重点工作（合成验收）';
  await page.locator('#chat-composer').fill(firstPrompt);
  await page.locator('button[aria-label="发送消息"]').click();
  await page.locator('#settings-section-title', { hasText: /^模型服务$/u }).waitFor();
  await page.locator('.model-return-notice', { hasText: '连接后返回这里发送' }).waitFor();
  check(messagePosts.length === 0 && retries.length === 0, 'unconfigured send never submits POST');

  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.getByText('填写 API key', { exact: true }).click();
  await page.locator('.api-key-form input').fill('synthetic-held-valid');
  await page.getByRole('button', { name: '连接并验证', exact: true }).click();

  await until(async () => (await json('/__e2e/state')).held === true, 'held verification is in flight');
  await page.screenshot({ path: join(out, 'connect-testing-1280.png') });
  check((await json('/api/status')).mode === 'unconfigured', 'held verification has not persisted connection early');
  check(
    (await json('/api/models')).connections.find(c => c.providerId === 'deepseek')?.status === 'disconnected',
    'held candidate stays disconnected before verification returns',
  );

  await json('/__e2e/release', {});
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  await page.locator('.connect-toast', { hasText: '模型已连接，可以发送了' }).waitFor();
  await until(
    async () => (await json('/api/status')).mode === 'live' && !(await json('/__e2e/state')).held,
    'host reports live after verification release',
  );
  check((await page.locator('#chat-composer').inputValue()) === firstPrompt, 'draft stays intact when returning to chat');
  check(
    messagePosts.length === 0 && retries.length === 0 && (await json('/__e2e/state')).answers === 0,
    'connecting never auto-sends user draft or simulated retries',
  );

  // User explicitly sends the draft once connected.
  await page.locator('button[aria-label="发送消息"]').click();
  await page.locator('.message.assistant', { hasText: '离线合成验收回复' }).waitFor();
  check(messagePosts.length === 1, 'explicit manual send submits one real POST');
  check((await json('/__e2e/state')).answers === 1, 'one synthetic live provider call for the answer');

  const bots = await json('/api/bots');
  const main = bots.bots.find(bot => bot.isMain);
  check(Boolean(main), 'main bot exists');
  const chat = await json(`/api/bots/${encodeURIComponent(main.botId)}/chat`);
  const sentTask = chat.tasks.find(task => task.prompt === firstPrompt && task.status === 'succeeded');
  check(Boolean(sentTask), 'real backend persisted succeeded synthetic task');
  check(
    chat.messages.some(message => message.taskId === sentTask.taskId && message.role === 'assistant'
      && message.content.includes('离线合成验收回复')),
    'real runtime saved synthetic assistant reply',
  );

  const replay = await json(`/api/bots/${encodeURIComponent(main.botId)}/messages`, messagePosts[0]);
  check(replay.taskId === sentTask.taskId, 'repeating exact requestId returns the existing task');
  check((await json('/__e2e/state')).answers === 1, 'idempotent replay does not invoke a second provider answer');

  await page.reload();
  await page.locator(`#task-message-${sentTask.taskId}-assistant`, { hasText: '离线合成验收回复' }).waitFor();
  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 667 : 800 });
    await page.locator(`#task-message-${sentTask.taskId}-assistant`).scrollIntoViewIfNeeded();
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `success (${width}px): no overflow`);
    await page.screenshot({ path: join(out, `connect-success-${width}.png`) });
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('.account-button').click();
  await page.getByRole('menuitem', { name: '设置…', exact: true }).click();
  await page.locator('.settings-nav button', { hasText: '模型服务' }).click();
  await page.locator('.settings-nav button[aria-current="page"]').filter({ hasText: /^模型服务$/u }).waitFor();
  check(
    (await page.textContent('.settings-nav button[aria-current="page"]'))?.trim() === '模型服务',
    'settings directory opens real model management',
  );
  await page.keyboard.press('Escape');
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });

  // Disconnect and enable synthetic answer failure: verification succeeds, explicit send fails and never looks completed.
  const disconnect = await fetch(`${base}/api/models/connections/deepseek`, { method: 'DELETE' });
  check(disconnect.ok, 'disconnect synthetic provider');
  await json('/__e2e/fail-answer', {});
  await page.reload();

  const failedPrompt = '整理第二份合成资料';
  await page.locator('#chat-composer').fill(failedPrompt);
  await page.locator('button[aria-label="发送消息"]').click();
  await page.locator('.model-return-notice', { hasText: '连接后返回这里发送' }).waitFor();
  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.getByText('填写 API key', { exact: true }).click();
  await page.locator('.api-key-form input').fill('synthetic-valid');
  await page.getByRole('button', { name: '连接并验证', exact: true }).click();
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  await page.locator('.connect-toast', { hasText: '模型已连接，可以发送了' }).waitFor();
  check(messagePosts.length === 1, 'second connection also requires explicit user send');

  await page.locator('button[aria-label="发送消息"]').click();
  await page.locator('.failed-task-notice').waitFor();
  const failedChat = await json(`/api/bots/${encodeURIComponent(main.botId)}/chat`);
  const failed = failedChat.tasks.find(task => task.prompt === failedPrompt && task.status === 'failed');
  check(Boolean(failed), 'real backend exposes failed task state');
  check(
    !failedChat.messages.some(message => message.taskId === failed.taskId && message.role === 'assistant'),
    'failed task never writes an assistant completion message',
  );

  await page.reload();
  await page.locator('.failed-task-notice').waitFor();
  check(pageErrors.length === 0, 'no browser page errors');
  writeFileSync(join(out, 'connect-model-e2e.json'), JSON.stringify({
    sentTaskId: sentTask.taskId,
    failedTaskId: failed.taskId,
    posts: messagePosts.length,
    retries: retries.length,
    state: await json('/__e2e/state'),
    pageErrors,
  }, null, 2));
} finally {
  await browser.close();
}
