// Existing connect-model-host.mts supplies only synthetic providers and keys; no real model or paid network is used.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base), 'Use an isolated loopback fixture host');
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });

const DEADLINE_MS = 15000;
const POLL_MS = 25;

async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (!await read()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await new Promise(accept => setTimeout(accept, POLL_MS));
  }
}

async function api(path, body, method = 'POST') {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: HTTP ${response.status}`);
  return response.json();
}

await until(async () => { try { return (await fetch(base + '/api/status')).ok; } catch { return false; } }, 'synthetic fixture host');
assert.equal((await api('/api/status')).mode, 'unconfigured');
assert.equal((await api('/__e2e/state')).liveCalls, 0);
const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
assert(main, 'Expected main bot');

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME || undefined, headless: true });
const report = { synthetic: true, realProductHttp: true, syntheticProvidersOnly: true, cases: [], errors: [] };
let releaseOld;
let releaseFresh;

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(base);
  await page.locator('.welcome.welcome-onboarding').waitFor();
  await page.getByRole('button', { name: '连接模型服务', exact: true }).click();
  await page.locator('#settings-section-title', { hasText: /^模型服务$/u }).waitFor();
  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.getByText('填写 API key', { exact: true }).click();
  await page.locator('.api-key-form input').fill('synthetic-held-valid');
  await page.getByRole('button', { name: '连接并验证', exact: true }).click();

  await until(async () => (await api('/__e2e/state')).held, 'verification is held before persistence');
  assert.equal((await api('/api/status')).mode, 'unconfigured');

  let ready;
  let request;
  let used = false;
  let currentStatusAllowed = false;
  const captured = new Promise(accept => { ready = accept; });
  const oldAllowed = new Promise(accept => { releaseOld = accept; });
  const freshAllowed = new Promise(accept => { releaseFresh = accept; });

  await page.route(/\/api\/status$/u, async route => {
    if (used) {
      if (currentStatusAllowed) await freshAllowed;
      else currentStatusAllowed = true;
      return route.continue();
    }
    used = true;
    request = route.request();
    const response = await route.fetch();
    const body = await response.json();
    assert.equal(body.mode, 'unconfigured');
    ready();
    await oldAllowed;
    await route.fulfill({ response, json: body });
  });

  const current = (await api('/api/bots')).bots.find(bot => bot.botId === main.botId);
  await api(`/api/bots/${main.botId}`, {
    expectedProfileVersion: current.profileVersion,
    patch: { purpose: '触发连接前的真实全局读取' },
  }, 'PATCH');

  let timer;
  try {
    await Promise.race([captured, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Old status not captured')), DEADLINE_MS);
    })]);
  } finally {
    clearTimeout(timer);
  }

  await api('/__e2e/release', {});
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  await until(async () => (await api('/api/status')).mode === 'live' && !(await api('/__e2e/state')).held, 'live status after release');
  await page.locator('.composer-model-status.idle, .composer-model-status.ok').waitFor();
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));

  const beforeUnconfigured = await page.locator('.composer-model-status.unconfigured').count();
  const beforeWelcome = await page.locator('.welcome.welcome-onboarding').count();
  const beforeStrip = await page.locator('.simulation-strip').count();

  const arrived = page.waitForResponse(response => response.request() === request);
  releaseOld();
  await (await arrived).finished();
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));

  const afterUnconfigured = await page.locator('.composer-model-status.unconfigured').count();
  const afterWelcome = await page.locator('.welcome.welcome-onboarding').count();
  const afterStrip = await page.locator('.simulation-strip').count();
  const persisted = (await api('/api/status')).mode;
  const fixture = await api('/__e2e/state');

  report.cases.push({
    name: 'known-connection-survives-old-status-with-fresh-pending',
    beforeUnconfigured,
    afterUnconfigured,
    beforeWelcome,
    afterWelcome,
    beforeStrip,
    afterStrip,
    persisted,
    fixture,
  });
  await page.screenshot({ path: join(out, 'global-known-connection.png') });
} finally {
  releaseOld?.();
  releaseFresh?.();
  for (const context of browser.contexts()) {
    for (const page of context.pages()) await page.unrouteAll({ behavior: 'wait' });
  }
  await browser.close();
  writeFileSync(join(out, 'global-status-e2e.json'), JSON.stringify(report, null, 2));
}

console.log(JSON.stringify(report));
const result = report.cases[0];
process.exitCode = report.errors.length
  || !result
  || result.beforeUnconfigured !== 0
  || result.afterUnconfigured !== 0
  || result.beforeWelcome !== 0
  || result.afterWelcome !== 0
  || result.beforeStrip !== 0
  || result.afterStrip !== 0
  || result.persisted !== 'live'
  ? 1
  : 0;
