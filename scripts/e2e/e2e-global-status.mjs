// Existing connect-model-host.mts supplies only synthetic providers and keys; no real model or paid network is used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
assert.equal((await api('/api/status')).mode, 'simulation');
assert.equal((await api('/__e2e/state')).liveCalls, 0);
const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const source = await api(`/api/bots/${main.botId}/messages`, { content: '一条仅用于连接回执测试的合成消息', requestId: randomUUID() });
await until(async () => (await api(`/api/tasks/${source.taskId}`)).status === 'succeeded', 'Faux seed reply');
const browser = await chromium.launch();
const report = { synthetic: true, realProductHttp: true, syntheticProvidersOnly: true, cases: [], errors: [] };
let releaseOld;
let releaseFresh;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', id);
  }, main.botId);
  await page.goto(base);
  await page.locator('.simulated-connect-button').click();
  await page.locator('.connect-provider-card.selected input').fill('synthetic-held-valid');
  await page.locator('.connect-submit-btn').click();
  await page.locator('.connect-spinner').waitFor();
  await until(async () => (await api('/__e2e/state')).held, 'verification is held before persistence');
  let ready;
  let request;
  let used = false;
  const captured = new Promise(accept => { ready = accept; });
  const oldAllowed = new Promise(accept => { releaseOld = accept; });
  const freshAllowed = new Promise(accept => { releaseFresh = accept; });
  await page.route(/\/api\/status$/u, async route => {
    if (used) { await freshAllowed; return route.continue(); }
    used = true;
    request = route.request();
    const response = await route.fetch();
    assert.equal((await response.json()).mode, 'simulation');
    ready();
    await oldAllowed;
    await route.fulfill({ response });
  });
  const current = (await api('/api/bots')).bots.find(bot => bot.botId === main.botId);
  await api(`/api/bots/${main.botId}`, { expectedProfileVersion: current.profileVersion,
    patch: { purpose: '触发连接前的真实全局读取' } }, 'PATCH');
  let timer;
  try {
    await Promise.race([captured, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Old status not captured')), DEADLINE_MS);
    })]);
  } finally { clearTimeout(timer); }
  await api('/__e2e/release', {});
  await page.locator('.connect-model-dialog').waitFor({ state: 'detached' });
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
  const before = await page.locator('.simulation-strip').count();
  const arrived = page.waitForResponse(response => response.request() === request);
  releaseOld();
  await arrived;
  await (await arrived).finished();
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
  const after = await page.locator('.simulation-strip').count();
  const persisted = (await api('/api/status')).mode;
  const fixture = await api('/__e2e/state');
  report.cases.push({ name: 'known-connection-survives-old-status-with-fresh-pending', before, after, persisted, fixture });
  await page.screenshot({ path: join(out, 'global-known-connection.png') });
} finally {
  releaseOld?.();
  releaseFresh?.();
  await browser.close();
  writeFileSync(join(out, 'global-status-e2e.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
const result = report.cases[0];
process.exitCode = report.errors.length || !result || result.before !== 0 || result.after !== 0 || result.persisted !== 'live' ? 1 : 0;
