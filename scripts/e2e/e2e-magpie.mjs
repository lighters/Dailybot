// Usage: pnpm e2e e2e-magpie.mjs --keep (recipe: outOnly/noSeed, host: magpie-host.mts).
// Only the local Magpie gateway is synthetic; no product API interception or credential discovery.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE;
const playwrightPkg = process.env.DAILYBOT_E2E_PLAYWRIGHT || 'playwright-core';
const executablePath = process.env.DAILYBOT_E2E_CHROME || undefined;
if (!out || !base) {
  throw new Error('Expected output directory and host environment');
}
mkdirSync(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)(playwrightPkg);
const KEY = 'synthetic-magpie-e2e-key';
const TIMEOUT_MS = 30_000;
const MODELS_API = '**/api/models';
const assertions = [];
function check(condition, label) {
  if (!condition) throw new Error(label);
  assertions.push(label);
  console.log(`PASS: ${label}`);
}
async function json(path, body) {
  const response = await fetch(`${base}${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  check(response.ok, `HTTP ${response.status}: ${path}`);
  return response.json();
}
function otherConnections(state) {
  return state.connections.filter(connection => connection.providerId !== 'magpie');
}
function unavailable(state) {
  return state.connections.find(connection => connection.providerId === 'magpie')?.status === 'disconnected'
    && !Object.values(state.routing).some(route => route?.providerId === 'magpie');
}
const browser = await chromium.launch({ executablePath, headless: true });
const pageErrors = [];
const evidence = { assertions, pageErrors, failures: [] };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(TIMEOUT_MS);
  page.on('pageerror', error => pageErrors.push(error.message));
  async function action(button, path, method = 'POST', success = true) {
    const [response] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === path
        && response.request().method() === method),
      button.click(),
    ]);
    check(success ? response.ok() : response.status() >= 400,
      `${method} ${path}: ${success ? 'accepted' : 'rejected'} (${response.status()})`);
    // Wait for the UI's async handler to consume the response before another operation.
    await page.waitForFunction(() => !document.querySelector('.connection-row[aria-busy="true"]'));
  }
  async function selectMagpie() {
    await page.getByRole('button', { name: '添加服务', exact: true }).waitFor();
    const saved = page.locator('.settings-provider').filter({ has: page.getByText('Magpie', { exact: true }) });
    if (await saved.count()) {
      await saved.getByRole('button', { name: '管理', exact: true }).click();
    } else {
      await page.getByRole('button', { name: '添加服务', exact: true }).click();
      await page.getByRole('textbox', { name: '查找模型服务', exact: true }).fill('Magpie');
      await page.locator('.settings-provider-choice').filter({ has: page.getByText('Magpie', { exact: true }) }).click();
    }
    await row.waitFor();
  }
  async function openSettings() {
    await page.locator('.account-button').click();
    await page.getByRole('menuitem', { name: '设置…', exact: true }).click();
    await page.locator('.settings-dialog').waitFor();
    await page.locator('.settings-nav').getByRole('button', { name: '模型服务', exact: true }).click();
    await selectMagpie();
  }
  const row = page.locator('.connection-row').filter({ has: page.getByText('Magpie', { exact: true }) });
  const picker = page.getByRole('combobox', { name: '默认模型', exact: true });
  const pickerGroup = page.locator('.settings-default-model');
  const back = page.locator('.settings-pane').getByRole('button', { name: '模型服务', exact: true });
  async function shots(label, locator = row) {
    for (const width of [1280, 1920, 375]) {
      await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
      await locator.scrollIntoViewIfNeeded();
      const overflow = await page.evaluate(() => {
        const pane = document.querySelector('.settings-pane') ?? document.documentElement;
        return { width: pane.clientWidth, scroll: pane.scrollWidth };
      });
      check(overflow.scroll <= overflow.width, `${label} ${width}: no horizontal overflow`);
      await page.screenshot({ path: join(out, `magpie-${label}-${width}.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  const fixture = await json('/__e2e/magpie');
  const before = await json('/api/models');
  check(fixture.counters.hello === 0 && fixture.counters.models === 0 && fixture.counters.completions === 0,
    'unconnected host never probes Magpie');
  await page.goto(base);
  await openSettings();
  check(unavailable(await json('/api/models')), 'unconnected Magpie is unavailable for routing');
  await shots('unconnected');
  check(JSON.stringify((await json('/__e2e/magpie')).counters) === JSON.stringify(fixture.counters),
    'opening and searching settings does not probe Magpie');
  await row.getByLabel('Magpie 地址', { exact: true }).fill(fixture.fakeURL);
  await row.getByLabel('网关密钥（可选）', { exact: true }).fill(KEY);
  for (const mode of ['bad-catalog', 'unauthorized', 'offline']) {
    await json('/__e2e/magpie/control', { mode });
    await action(row.getByRole('button', { name: '检查并连接', exact: true }), '/api/models/magpie', 'POST', false);
    await row.getByRole('alert').waitFor();
    const state = await json('/api/models');
    check(unavailable(state), `${mode}: failed connection is not saved or routable`);
    check(state.liveUsed === before.liveUsed && JSON.stringify(state.budget) === JSON.stringify(before.budget),
      `${mode}: failure preserves request usage and budget`);
    evidence.failures.push({ mode, message: await row.getByRole('alert').textContent() });
  }
  await json('/__e2e/magpie/control', { mode: 'ok' });
  await action(row.getByRole('button', { name: '检查并连接', exact: true }), '/api/models/magpie');
  await row.getByText('目录中有 2 个模型', { exact: true }).waitFor();
  const connected = await json('/api/models');
  check(connected.connections.find(connection => connection.providerId === 'magpie')?.status === 'connected',
    'explicit UI connection is persisted');
  check(Object.values(connected.routing).some(route => route?.providerId === 'magpie' && route.modelId === 'fixture/chat'),
    'verified directory is available for real task routing');
  await shots('connected');
  await action(row.getByRole('button', { name: '刷新模型', exact: true }), '/api/models/magpie/refresh');
  const refreshed = await json('/__e2e/magpie');
  check(refreshed.counters.hello > fixture.counters.hello && refreshed.counters.models > fixture.counters.models,
    'explicit connection and refresh reach the real gateway catalog endpoints');
  check(refreshed.counters.completions === 0 && refreshed.liveCalls === 0 && refreshed.calls.length === 0,
    'connection and refresh issue no inference and reserve no requests');
  await page.reload();
  await page.locator('.settings-dialog').waitFor();
  await selectMagpie();
  await row.getByText('目录中有 2 个模型', { exact: true }).waitFor();
  check((await json('/__e2e/magpie')).counters.completions === 0, 'page reload issues no inference');
  await back.click();
  await picker.getByText('自动选择', { exact: true }).waitFor();
  check(await picker.count() === 1, 'the settings overview has a single default model control');
  await shots('default-auto', pickerGroup);
  await picker.press('Enter');
  const models = page.getByRole('listbox', { name: '默认模型' });
  const strongOption = models.getByRole('option', { name: `${fixture.strongModel} · Magpie`, exact: true });
  await strongOption.waitFor();
  await page.keyboard.press('Escape');
  await models.waitFor({ state: 'hidden' });
  check(await picker.evaluate(el => el === document.activeElement), 'Escape returns focus to the model control');
  const staleRead = Promise.withResolvers();
  const releaseRead = Promise.withResolvers();
  const delaySavedRead = async route => {
    const response = await route.fetch();
    if ((await response.json()).modelPreference?.modelId === fixture.strongModel) {
      staleRead.resolve();
      await releaseRead.promise;
    }
    await route.fulfill({ response });
  };
  await page.route(MODELS_API, delaySavedRead);
  try {
    await picker.press('Enter');
    await action(strongOption, '/api/models/preference', 'PUT');
    await Promise.race([staleRead.promise, delay(TIMEOUT_MS, undefined, { ref: false }).then(() => {
      throw new Error('Expected to delay a read of the saved default model');
    })]);
    const otherClient = await page.request.put(`${base}/api/models/preference`, {
      data: { model: { providerId: 'magpie', modelId: 'fixture/chat' } },
    });
    check(otherClient.ok(), 'another client can change the workspace default model');
    await picker.getByText('fixture/chat · Magpie', { exact: true }).waitFor();
  } finally {
    releaseRead.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
  await page.locator('.model-preference-trigger[data-readonly]').waitFor({ state: 'hidden' });
  check((await picker.textContent()).includes('fixture/chat · Magpie'), 'a delayed settings response cannot overwrite the newer model');
  await picker.press('Enter');
  await action(strongOption, '/api/models/preference', 'PUT');
  await picker.getByText(fixture.strongModel, { exact: false }).waitFor();
  await shots('default-manual', pickerGroup);
  await page.reload();
  await picker.getByText(fixture.strongModel, { exact: false }).waitFor();
  const selected = await json('/api/models');
  check(selected.modelPreference.modelId === fixture.strongModel && selected.liveUsed === 0,
    'the chosen model survives settings reload without reserving a request');
  await page.setViewportSize({ width: 375, height: 812 });
  await picker.click();
  await strongOption.waitFor();
  await page.screenshot({ path: join(out, 'magpie-default-options-375.png') });
  await page.keyboard.press('Escape');
  await models.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  await page.locator('#chat-composer').fill('请核对三项合成工作并回复离线验收标记。');
  const bots = await json('/api/bots');
  const main = bots.bots.find(bot => bot.isMain);
  check(Boolean(main), 'main assistant exists');
  await action(page.getByRole('button', { name: '发送消息', exact: true }), `/api/bots/${main.botId}/messages`);
  let task;
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const response = await fetch(`${base}/api/bots/${main.botId}/chat`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Chat read failed: ${response.status}`);
    const chat = await response.json();
    task = chat.tasks.find(item => item.status === 'succeeded' && item.response?.includes(fixture.reply));
    if (task) break;
    const failed = chat.tasks.find(item => item.status === 'failed');
    if (failed) throw new Error(`Synthetic task failed: ${failed.error}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  check(Boolean(task), 'real Pi task persisted the fixed synthetic SSE reply');
  const message = page.locator(`#task-message-${task.taskId}-assistant`);
  await message.getByText(fixture.reply, { exact: false }).waitFor();
  await shots('reply', message);
  const answered = await json('/__e2e/magpie');
  check(answered.counters.completions > 0 && answered.liveCalls > 0 && answered.calls.length > 0,
    'real inference is present in both fixture counter and product request ledger');
  check(answered.calls.every(call => call.provider === 'magpie' && call.model_id === fixture.strongModel && call.status === 'done'),
    'ledger records successful requests for the manually selected model');
  const beforeDisconnect = await json('/api/models');
  await openSettings();
  await action(row.getByRole('button', { name: '断开', exact: true }), '/api/models/connections/magpie', 'DELETE');
  await row.getByText('未连接', { exact: true }).waitFor();
  const disconnected = await json('/api/models');
  check(unavailable(disconnected), 'disconnect makes Magpie unavailable');
  check(JSON.stringify(otherConnections(disconnected)) === JSON.stringify(otherConnections(beforeDisconnect)),
    'disconnect preserves every other model connection');
  check(JSON.stringify(disconnected.budget) === JSON.stringify(before.budget)
    && disconnected.liveUsed === beforeDisconnect.liveUsed, 'disconnect preserves budgets and request usage');
  await shots('disconnected');
  await back.click();
  await picker.getByText('不可用', { exact: false }).waitFor();
  check((await json('/api/models')).availability.mode === 'unavailable', 'disconnect retains the selection and blocks new model requests');
  await picker.click();
  await action(models.getByRole('option', { name: '自动选择', exact: true }), '/api/models/preference', 'PUT');
  await picker.getByText('自动选择', { exact: true }).waitFor();
  check((await json('/api/models')).modelPreference === null, 'switching back to automatic mode clears the fixed selection');
  await page.reload();
  await page.locator('.settings-dialog').waitFor();
  await selectMagpie();
  await row.getByText('未连接', { exact: true }).waitFor();
  check(unavailable(await json('/api/models')), 'disconnected state persists after page reload');
  const finalFixture = await json('/__e2e/magpie');
  check(finalFixture.counters.completions === answered.counters.completions, 'disconnect does not trigger inference');
  check(finalFixture.counters.unexpected === 0, 'gateway received only the expected Magpie endpoints');
  check(!(await page.textContent('body')).includes(KEY), 'synthetic key is absent from rendered content');
  check(pageErrors.length === 0, 'no browser page errors');
  Object.assign(evidence, { taskId: task.taskId, fixture: finalFixture, budget: disconnected.budget });
} catch (error) {
  evidence.error = error.message;
  throw error;
} finally {
  writeFileSync(join(out, 'magpie-e2e.json'), JSON.stringify(evidence, null, 2));
  await browser.close();
}
