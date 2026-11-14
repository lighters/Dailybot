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
function check(condition, label) {
  if (!condition) throw new Error(label);
  console.log(`PASS: ${label}`);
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
  const retries = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/retry-simulation')) retries.push(request.postDataJSON());
  });
  await page.goto(base);
  await page.locator('.connect-card button.primary').click();
  await page.locator('#settings-section-title', { hasText: '模型服务' }).waitFor();
  await page.getByRole('button', { name: '添加服务', exact: true }).click();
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
    const status = await json('/api/status');
    const models = await json('/api/models');
    check(status.mode === 'simulation', `${key}: failure keeps simulation`);
    check(models.connections.find(connection => connection.providerId === 'deepseek').status === 'disconnected',
      `${key}: candidate key is not stored`);
    check((await json('/__e2e/state')).liveCalls === 0, `${key}: verification does not use the task request budget`);
    check(!(await page.textContent('body')).includes('upstream secret'), 'upstream error body stays hidden');
  }
  await page.locator('.settings-close').click();
  await page.locator('#chat-composer').fill('帮我整理今天的三件重点工作（合成验收）');
  await page.locator('button[aria-label="发送消息"]').click();
  await page.waitForSelector('.simulated-connect-button');
  check(await page.locator('.simulation-strip button').count() === 0, 'one visible connect button after a simulated reply');
  await page.locator('.simulated-connect-button').click();
  await page.locator('.connect-provider-card.selected input').fill('synthetic-held-valid');
  await page.locator('.connect-submit-btn').click();
  await page.waitForSelector('.connect-spinner');
  await page.screenshot({ path: join(out, 'connect-testing-1280.png') });
  check((await json('/api/status')).mode === 'simulation', 'held verification has not saved the candidate');
  await json('/__e2e/release', {});
  await page.waitForSelector('.connect-model-dialog', { state: 'detached' });
  await page.waitForSelector('.simulated-resent-note:text-is("模拟回复 · 已用真实模型重新回答")');
  check(retries.length === 1, 'successful connection admits one real re-answer');
  const bots = await json('/api/bots');
  const main = bots.bots.find(bot => bot.isMain);
  const chat = await json(`/api/bots/${main.botId}/chat`);
  const source = chat.tasks.find(task => task.simulationRetryTaskId);
  const retry = chat.tasks.find(task => task.taskId === source?.simulationRetryTaskId);
  check(Boolean(retry && retry.status === 'succeeded' && retry.simulationRetryOf === source.taskId),
    'real backend persisted the successful source/re-answer link');
  check(chat.messages.some(message => message.taskId === retry.taskId && message.role === 'assistant'),
    'real runtime saved the new assistant reply');
  const replay = await json(`/api/tasks/${source.taskId}/retry-simulation`, { requestId: 'e2e-repeat-connection' });
  check(replay.taskId === retry.taskId, 'another connection callback returns the existing re-answer');
  check((await json('/__e2e/state')).answers === 1, 'one synthetic live provider call for the answer');
  await page.reload();
  await page.waitForSelector('.simulated-resent-note:text-is("模拟回复 · 已用真实模型重新回答")');
  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 667 : 800 });
    await page.locator(`#task-message-${retry.taskId}-assistant`).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `connect-success-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('.account-button').click();
  await page.getByRole('menuitem', { name: '设置…', exact: true }).click();
  await page.locator('.settings-nav button', { hasText: '模型服务' }).click();
  await page.locator('.settings-nav button[aria-current="page"]').filter({ hasText: /^模型服务$/u }).waitFor();
  check((await page.textContent('.settings-nav button[aria-current="page"]')).trim() === '模型服务',
    'settings directory opens real model management');
  await page.keyboard.press('Escape');

  // The next connection verifies successfully, but the actual answer fails. No completed badge may appear for it.
  const disconnect = await fetch(`${base}/api/models/connections/deepseek`, { method: 'DELETE' });
  check(disconnect.ok, 'disconnect synthetic provider');
  await json('/__e2e/fail-answer', {});
  await page.reload();
  await page.locator('#chat-composer').fill('整理第二份合成资料');
  await page.locator('button[aria-label="发送消息"]').click();
  await page.waitForSelector('.simulated-connect-button');
  await page.locator('.simulated-connect-button').click();
  await page.locator('.connect-provider-card.selected input').fill('synthetic-valid');
  await page.locator('.connect-submit-btn').click();
  await page.waitForSelector('.failed-task-notice:has-text("真实回复未完成")');
  const failedChat = await json(`/api/bots/${main.botId}/chat`);
  const failed = failedChat.tasks.find(task => task.simulationRetryOf && task.status === 'failed');
  check(Boolean(failed), 'real backend exposes failed re-answer state');
  const sourceMessage = page.locator(`#task-message-${failed.simulationRetryOf}-assistant`);
  check(!(await sourceMessage.textContent()).includes('已用真实模型重新回答'), 'failed answer never gets a completion badge');
  await page.reload();
  await page.waitForSelector('.failed-task-notice:has-text("真实回复未完成")');
  check(pageErrors.length === 0, 'no browser page errors');
  writeFileSync(join(out, 'connect-model-e2e.json'), JSON.stringify({
    sourceTaskId: source.taskId, retryTaskId: retry.taskId, failedTaskId: failed.taskId,
    requests: retries.length, state: await json('/__e2e/state'), pageErrors,
  }, null, 2));
} finally {
  await browser.close();
}
