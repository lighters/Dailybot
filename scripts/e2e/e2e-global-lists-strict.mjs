import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const repo = await realpath(resolve(import.meta.dirname, '../..'));
const require = createRequire(join(repo, 'package.json'));
const { chromium } = require(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const dir = await mkdtemp(join(tmpdir(), 'dailybot-global-lists-strict-'));
const DEADLINE_MS = 15000;
const POLL_MS = 25;
async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (!await read()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await new Promise(accept => setTimeout(accept, POLL_MS));
  }
}
async function port() {
  const server = netServer();
  await new Promise(accept => server.listen(0, '127.0.0.1', accept));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const value = address.port;
  await new Promise(accept => server.close(accept));
  return value;
}
const basePort = await port();
const base = `http://127.0.0.1:${basePort}`;
const environment = { ...process.env, DAILYBOT_DATA_DIR: join(dir, 'data'), DAILYBOT_PORT: String(basePort),
  DAILYBOT_BIND_HOST: '127.0.0.1', DAILYBOT_SEARCH_PROVIDER: 'faux' };
delete environment.DAILYBOT_FREE_GATEWAY_URL;
delete environment.DAILYBOT_ENTERPRISE_GATEWAY_URL;
const host = spawn(process.execPath, [join(repo, 'dist/server/app/server.js'), '--test-simulation'], {
  cwd: repo, env: environment, stdio: ['ignore', 'pipe', 'pipe'],
});
let hostLog = '';
host.stdout.on('data', chunk => { hostLog += chunk.toString(); });
host.stderr.on('data', chunk => { hostLog += chunk.toString(); });
const vite = await createServer({
  configFile: false, root: join(repo, 'web'), cacheDir: join(dir, 'cache'),
  server: { host: '127.0.0.1', port: await port(), strictPort: true,
    fs: { allow: [repo, await realpath(join(repo, 'node_modules'))] }, proxy: { '/api': base } },
});
const report = { synthetic: true, realProductReads: true, strictMode: true, repo, cases: [], failures: [], errors: [] };
let browser;
async function rendered(page) {
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
}
try {
  await until(async () => { try { return (await fetch(base + '/api/status')).ok; } catch { return false; } }, 'temporary Faux host');
  assert.equal((await (await fetch(base + '/api/status')).json()).mode, 'simulation');
  const main = (await (await fetch(base + '/api/bots')).json()).bots.find(bot => bot.isMain);
  await vite.listen();
  const address = vite.httpServer.address();
  assert(address && typeof address !== 'string');
  const web = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch();
  for (const shown of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    try {
      await page.addInitScript(id => {
        localStorage.setItem('dailybot.onboarding.completed', 'true');
        localStorage.setItem('dailybot.selected', id);
      }, main.botId);
      const held = [];
      let allowNew = false;
      await page.route(/\/api\/bots$/u, async route => {
        if (allowNew) return route.fallback();
        let release;
        let finish;
        const allowed = new Promise(accept => { release = accept; });
        const done = new Promise(accept => { finish = accept; });
        const record = { request: route.request(), release, done };
        held.push(record);
        const response = await route.fetch();
        await allowed;
        if (held[0] === record) await route.fulfill({ status: 503, json: { error: '合成StrictMode旧全局读取失败' } });
        else await route.fulfill({ response });
        finish();
      });
      await page.goto(web);
      await until(() => held.length >= 2, 'real StrictMode cleanup/setup');
      async function release(record) {
        const arrived = page.waitForResponse(response => response.request() === record.request);
        record.release();
        await Promise.all([arrived, record.done]);
        await (await arrived).finished();
        await rendered(page);
      }
      if (shown) {
        allowNew = true;
        await Promise.all(held.slice(1).map(release));
        await page.locator('.bot-heading').filter({ hasText: main.name }).waitFor();
      }
      await release(held[0]);
      const alerts = await page.locator('.error-banner').allInnerTexts();
      report.cases.push({ name: `strict-old-global-error-new-${shown ? 'shown' : 'pending'}`, reads: held.length, alerts });
      if (alerts.length) report.failures.push(`strict:${shown}`);
      if (!shown) {
        allowNew = true;
        await Promise.all(held.slice(1).map(release));
        await page.locator('.bot-heading').filter({ hasText: main.name }).waitFor();
      }
      await page.screenshot({ path: join(out, `global-lists-strict-${shown ? 'shown' : 'pending'}.png`) });
    } finally { await context.close(); }
  }
} finally {
  if (browser) await browser.close();
  await vite.close();
  host.kill('SIGTERM');
  await until(() => host.exitCode !== null || host.signalCode !== null, 'owned host shutdown');
  await writeFile(join(out, 'global-lists-strict-host.log'), hostLog);
  await writeFile(join(out, 'global-lists-strict.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
