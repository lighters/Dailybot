import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
const repo = await realpath(resolve(import.meta.dirname, '../..'));
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const dir = await mkdtemp(join(tmpdir(), 'dailybot-bot-context-strict-'));
const DEADLINE_MS = 15000;
const POLL_MS = 50;
const report = { synthetic: true, realProductHttp: true, strictMode: true, cases: [], failures: [], errors: [] };
async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    if (await read()) return;
    await new Promise(resolveWait => setTimeout(resolveWait, POLL_MS));
  }
  throw new Error(`Timed out: ${label}`);
}
async function availablePort() {
  const server = createNetServer();
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  await new Promise(resolveClose => server.close(resolveClose));
  return port;
}
const port = await availablePort();
const base = `http://127.0.0.1:${port}`;
const host = spawn(process.execPath, [join(repo, 'dist/server/app/server.js'), '--test-simulation'], {
  cwd: repo, env: { ...process.env, DAILYBOT_DATA_DIR: join(dir, 'data'), DAILYBOT_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let hostLog = '';
host.stdout.on('data', chunk => { hostLog += chunk.toString(); });
host.stderr.on('data', chunk => { hostLog += chunk.toString(); });
const vite = await createServer({
  configFile: false, root: join(repo, 'web'), cacheDir: join(dir, 'vite-cache'),
  server: { host: '127.0.0.1', port: await availablePort(), strictPort: true,
    fs: { allow: [repo, await realpath(join(repo, 'node_modules'))] }, proxy: { '/api': base } },
});
let browser;
async function api(path, body) {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: ${response.status}`);
  return response.json();
}
async function rendered(page) {
  await page.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
}
try {
  await until(async () => {
    try { return (await fetch(base + '/api/status')).ok; } catch { return false; }
  }, 'temporary Faux host');
  assert.equal((await api('/api/status')).mode, 'simulation');
  await vite.listen();
  const address = vite.httpServer.address();
  assert(address && typeof address !== 'string');
  const web = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch();
  for (const newerShown of [false, true]) {
    const bot = (await api('/api/bots', { name: `严格访问-${newerShown ? 'shown' : 'pending'}`,
      purpose: '仅使用合成资料', requestId: randomUUID() })).bot;
    await api(`/api/bots/${bot.botId}/library`, { title: '正确资料', content: '合成资料', requestId: randomUUID() });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    try {
      await page.addInitScript(id => {
        localStorage.setItem('dailybot.onboarding.completed', 'true');
        localStorage.setItem('dailybot.selected', id);
      }, bot.botId);
      const held = [];
      let allowNew = false;
      await page.route(new RegExp(`/api/bots/${bot.botId}/details$`), async route => {
        if (allowNew) return route.fallback();
        let release;
        let finish;
        const allowed = new Promise(resolveAllowed => { release = resolveAllowed; });
        const done = new Promise(resolveDone => { finish = resolveDone; });
        const record = { request: route.request(), release, done };
        held.push(record);
        const response = await route.fetch();
        await allowed;
        if (held[0] === record) await route.fulfill({ status: 503, json: { error: '合成StrictMode首次读取失败' } });
        else await route.fulfill({ response });
        finish();
      });
      await page.goto(web);
      await page.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
      await until(() => held.length >= 2, 'StrictMode cleanup/setup creates distinct reads');
      async function release(record) {
        const arrived = page.waitForResponse(response => response.request() === record.request);
        record.release();
        await Promise.all([arrived, record.done]);
        await (await arrived).finished();
        await rendered(page);
      }
      if (newerShown) {
        allowNew = true;
        await Promise.all(held.slice(1).map(release));
        await page.locator('.library-context-line').filter({ hasText: '正确资料' }).waitFor();
      }
      await release(held[0]);
      const alerts = await page.locator('.error-banner').allInnerTexts();
      const line = await page.locator('.library-context-line').allInnerTexts();
      report.cases.push({ name: `strict-old-failure-new-${newerShown ? 'shown' : 'pending'}`,
        reads: held.length, alerts, line });
      if (alerts.length || (!newerShown && !line.join('').includes('正在读取'))) report.failures.push(`strict:${newerShown}`);
      if (!newerShown) {
        allowNew = true;
        await Promise.all(held.slice(1).map(release));
        await page.locator('.library-context-line').filter({ hasText: '正确资料' }).waitFor();
      }
      await page.screenshot({ path: join(out, `bot-context-strict-${newerShown ? 'shown' : 'pending'}.png`) });
    } finally { await context.close(); }
  }
  {
    const bot = (await api('/api/bots', { name: '当前读取失败与恢复', purpose: '仅使用合成资料',
      requestId: randomUUID() })).bot;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    try {
      await page.addInitScript(id => {
        localStorage.setItem('dailybot.onboarding.completed', 'true');
        localStorage.setItem('dailybot.selected', id);
      }, bot.botId);
      let mode = 'failed';
      await page.route(new RegExp(`/api/bots/${bot.botId}/details$`), async route => {
        if (mode === 'valid') return route.fallback();
        if (mode === 'failed') return route.fulfill({ status: 503, json: { error: '合成当前资料读取失败' } });
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), deliverables: [null] } });
      });
      await page.goto(web);
      await page.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
      await page.locator('.error-banner').waitFor();
      const initial = await page.locator('.error-banner').allInnerTexts();
      const stuck = (await page.locator('.library-context-line').allInnerTexts()).join('').includes('正在读取');
      mode = 'valid';
      await api(`/api/bots/${bot.botId}/library`, { title: '恢复读取资料', content: '合成资料', requestId: randomUUID() });
      await page.locator('.library-context-line').filter({ hasText: '恢复读取资料' }).waitFor();
      const afterRecovery = await page.locator('.error-banner').allInnerTexts();
      await page.route(new RegExp(`/api/bots/${bot.botId}/messages$`), route => route.fulfill({
        status: 400, json: { error: '合成业务发送失败' },
      }));
      await page.locator('#chat-composer').fill('只用于检查独立错误的合成消息');
      await page.locator('#chat-composer').press('Enter');
      await page.locator('.error-banner').filter({ hasText: '合成业务发送失败' }).waitFor();
      await api(`/api/bots/${bot.botId}/library`, { title: '新鲜读取保留业务错误', content: '合成资料', requestId: randomUUID() });
      await page.locator('.library-context-line').filter({ hasText: '新鲜读取保留业务错误' }).waitFor();
      const business = await page.locator('.error-banner').allInnerTexts();
      mode = 'projection-failed';
      await api(`/api/bots/${bot.botId}/library`, { title: '不应部分投影的资料', content: '合成资料', requestId: randomUUID() });
      await page.locator('.error-banner').filter({ hasText: '资料刷新失败' }).waitFor();
      const projectionError = await page.locator('.error-banner').allInnerTexts();
      const afterProjection = await page.locator('.library-context-line').allInnerTexts();
      report.cases.push({ name: 'current-error-recovery-and-projection-boundary', initial, stuck, afterRecovery,
        business, projectionError, afterProjection, malformedResponseInjected: true });
      if (!initial.some(text => text.startsWith('资料刷新失败')) || stuck || afterRecovery.length
        || !business.some(text => text.startsWith('合成业务发送失败'))
        || !projectionError.some(text => text.startsWith('资料刷新失败'))
        || afterProjection.join('').includes('不应部分投影的资料')) {
        report.failures.push('current-error-recovery-and-projection-boundary');
      }
    } finally { await context.close(); }
  }
} finally {
  if (browser) await browser.close();
  await vite.close();
  host.kill('SIGTERM');
  await until(() => host.exitCode !== null || host.signalCode !== null, 'owned host shutdown');
  await writeFile(join(out, 'bot-context-strict-host.log'), hostLog);
  await writeFile(join(out, 'bot-context-strict.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
