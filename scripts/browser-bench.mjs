// node --import tsx scripts/browser-bench.mjs [--samples 20] [--history | --empty [--constrained]] [built checkout ...]
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

// The measured host runs its own production build, separate from the browser driver and the user's environment.
async function serve() {
  const dataDir = realpathSync(process.env.HOME);
  assert.equal(dirname(dataDir), realpathSync(tmpdir()));
  assert.match(basename(tmpdir()), /^dailybot-browser-\w{6}$/u);
  assert.match(basename(dataDir), /^run-\w{6}$/u);
  let attempted = false;
  const deny = async () => { attempted = true; throw new Error('Offline benchmark'); };
  globalThis.fetch = deny;
  const load = name => import(pathToFileURL(resolve('dist/server', name + '.js')));
  const { openApplication } = await load('app/bootstrap');
  const { createHttpServer } = await load('api/routes');
  const { FauxSearchProvider } = await load('connectors/search');
  const { officialWecomCliRelease } = await load('connectors/framework/wecom-install');
  const empty = process.env.DAILYBOT_BENCH_EMPTY === '1';
  const app = await openApplication({
    dataDir, computerHome: dataDir, testSimulation: !empty, searchProvider: new FauxSearchProvider(),
    searchFetch: deny, connectorFetch: deny, testWecomCliRelease: officialWecomCliRelease(),
  });
  try {
    assert.equal(realpathSync(app.dataDir), dataDir);
    assert.equal(app.models.availability().mode, empty ? 'unconfigured' : 'simulation');
    const server = await createHttpServer(app);
    const base = await server.listen({ host: '127.0.0.1', port: 0 });
    if (process.connected) {
      process.send(base);
      await once(process, 'disconnect');
    }
    await server.close();
    assert(!attempted);
  } finally {
    await app.close();
  }
}

async function withHost(cwd, root, empty, run) {
  const { instanceId } = await import('../src/app/health.ts');
  const home = mkdtempSync(join(root, 'run-'));
  if (!empty) copyFileSync(join(root, 'seed.sqlite'), join(home, 'product.sqlite'));
  const child = fork(fileURLToPath(import.meta.url), [], {
    cwd, execArgv: [], env: { HOME: home, TMPDIR: root, TMP: root, TEMP: root, DAILYBOT_BENCH_EMPTY: empty ? '1' : '0' },
  });
  const stopped = once(child, 'exit');
  try {
    const [base] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(30_000) }),
      stopped.then(() => { throw new Error('Benchmark host closed before startup'); }),
    ]);
    assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/u);
    const health = await fetch(base + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(5000) });
    assert.equal((await health.json()).instance, instanceId(home));
    await run(base);
  } finally {
    if (child.connected) child.disconnect();
    const timeout = setTimeout(() => child.kill(), 5000).unref();
    const [code] = await stopped;
    clearTimeout(timeout);
    assert.equal(code, 0, 'Benchmark host did not shut down cleanly');
  }
}

// Capture DOM events before React handles them. Browser time avoids counting the driver's polling interval.
function observe({ latest, history, empty }) {
  if (!empty) localStorage.setItem('dailybot.selected', 'bot-0');
  localStorage.setItem('dailybot.rail', 'expanded');
  performance.setResourceTimingBufferSize(5000);
  const times = window.measurements = {};
  const frame = requestAnimationFrame;
  const visible = (node, container) => {
    if (!node?.checkVisibility() || !container) return false;
    const rect = node.getBoundingClientRect(), area = container.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.top >= Math.max(area.top, 0) - 1
      && rect.bottom <= Math.min(area.bottom, innerHeight) + 1
      && rect.left >= Math.max(area.left, 0) - 1 && rect.right <= Math.min(area.right, innerWidth) + 1
      && node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  };
  function probe(name, target, start) {
    frame(function check() {
      const reply = document.getElementById('task-message-' + target.id + '-assistant');
      const body = reply?.querySelector('.message-body'), area = reply?.closest('.messages');
      if (body?.textContent.includes(target.tail)) {
        if (visible(body, area)) times[name + 'Visible'] ??= performance.now() - start;
        const steps = reply.querySelector('.task-steps-summary');
        if (steps?.textContent.includes('已完成 1 项') && visible(steps, area)) times[name + 'Steps'] ??= performance.now() - start;
      }
      if (!times[name + 'Visible'] || !times[name + 'Steps']) frame(check);
      else frame(() => { window.ready = name; });
    });
  }
  if (empty) {
    const watch = (key, selectors, start) => frame(function check() {
      const ready = selectors.every(selector => {
        const el = document.querySelector(selector);
        return visible(el, document.documentElement) && !el.disabled && !el.readOnly;
      });
      if (!ready) return frame(check);
      times[key] = performance.now() - start;
      frame(() => { window.ready = key; });
    });
    watch('welcome', ['.welcome-onboarding h1', '#chat-composer'], 0);
    document.addEventListener('click', event => {
      const add = '.side-panel button[aria-label="添加计划"]';
      if (event.target.closest('.bot-heading')) watch('plan', [add], performance.now());
      if (event.target.closest(add)) watch('form', ['.details-form input'], performance.now());
    }, true);
    return;
  }
  probe('boot', latest[0], 0);
  document.addEventListener('click', event => {
    if (event.target.closest('[data-bot-id="bot-1"]')) probe('switch', latest[1], performance.now());
    if (!history || !event.target.closest('.history-more')) return;
    const rows = document.querySelectorAll('.messages .message'), next = rows.length + 200;
    const anchor = rows[0], top = anchor.getBoundingClientRect().top, start = performance.now();
    frame(function check() {
      if (document.querySelectorAll('.messages .message').length !== next
        || document.querySelectorAll('.task-steps-timeline').length !== next / 2) return frame(check);
      frame(() => {
        times['history' + next] = performance.now() - start;
        times['driftPx' + next] = Math.abs(anchor.getBoundingClientRect().top - top);
        if (!visible(anchor, anchor.closest('.messages'))) throw new Error('Reading anchor lost');
      });
    });
  }, true);
  if (history) document.addEventListener('input', event => {
    if (event.target.id !== 'chat-composer') return;
    const start = performance.now(), n = document.querySelectorAll('.messages .message').length;
    frame(() => {
      times['type' + n] = performance.now() - start;
      frame(() => { times['typeFrame' + n] = performance.now() - start; });
    });
  }, true);
  window.openMarket = () => {
    const start = performance.now();
    location.hash = '#settings/connections';
    frame(function check() {
      const button = document.querySelector('[data-connector-edit="wecom"]');
      if (!button || button.disabled || !visible(button, button.closest('.settings-pane'))) return frame(check);
      times.catalog = performance.now() - start;
      frame(() => { window.ready = 'market'; });
    });
  };
}

async function expandHistory(page) {
  for (let n = 200; n <= 800; n += 200) {
    if (n > 200) {
      await page.evaluate(() => new Promise(done => {
        document.querySelector('.messages').scrollTo({ top: 0, behavior: 'instant' });
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }));
      await page.locator('.history-more').click();
      await page.waitForFunction(n => window.measurements['history' + n], n);
    }
    await page.locator('#chat-composer').focus();
    await page.keyboard.type('T');
    await page.waitForFunction(n => window.measurements['typeFrame' + n], n);
  }
}

async function visit(browser, base, fixture) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  try {
    const errors = [], counts = { apiRequests: 0, stepRequests: 0, chatRequests: 0 };
    await context.route(url => url.origin !== base, route => { errors.push('Unexpected origin'); return route.abort(); });
    const page = await context.newPage();
    if (fixture.constrained) {
      const session = await context.newCDPSession(page);
      await session.send('Emulation.setCPUThrottlingRate', { rate: 2 });
      await session.send('Network.enable');
      await session.send('Network.emulateNetworkConditions', {
        offline: false, latency: 10, downloadThroughput: 1_250_000, uploadThroughput: 1_000_000,
      });
    }
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', res => { if (res.status() >= 400) errors.push(res.status()); });
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== 'GET') errors.push(request.method());
      if (path.startsWith('/api/')) counts.apiRequests++;
      if (path.endsWith('/steps')) counts.stepRequests++;
      if (path.endsWith('/chat')) counts.chatRequests++;
    });
    await page.addInitScript(observe, fixture);
    await page.goto(base);
    const ready = stage => page.waitForFunction(name => window.ready === name, stage);
    if (fixture.empty) {
      await ready('welcome');
      await page.locator('.bot-heading').click();
      await ready('plan');
      await page.locator('.side-panel button[aria-label="添加计划"]').click();
      await ready('form');
    } else {
      await ready('boot');
      if (fixture.history) await expandHistory(page);
      await page.locator('[data-bot-id="bot-1"]').click();
      await ready('switch');
      await page.evaluate(() => window.openMarket());
      await ready('market');
    }
    const metrics = await page.evaluate(empty => {
      if (empty) {
        const assets = performance.getEntriesByType('resource').filter(r => /\/assets\/index-[\w-]+\.(css|js)$/.test(r.name));
        return { ...window.measurements, entryBytes: assets.reduce((bytes, r) => bytes + r.encodedBodySize, 0) };
      }
      const chat = id => performance.getEntriesByName(location.origin + '/api/bots/bot-' + id + '/chat')[0].duration;
      return { ...window.measurements, bootChatMs: chat(0), switchChatMs: chat(1) };
    }, fixture.empty);
    assert.deepEqual(errors, []);
    if (fixture.empty) assert(metrics.entryBytes > 0, 'Expected entry JS and CSS bytes');
    for (const [name, value] of Object.entries(metrics)) {
      assert(Number.isFinite(value) && value >= 0, name);
      if (name.startsWith('driftPx')) assert(value <= 1, name + ' moved by ' + value);
    }
    return { ...metrics, ...counts };
  } finally {
    await context.close();
  }
}

function summarize(rows) {
  return Object.fromEntries(Object.keys(rows[0]).map(key => {
    const values = rows.map(row => row[key]).sort((a, b) => a - b);
    const rank = p => Number(values[Math.ceil(p * values.length) - 1].toFixed(2));
    return [key, { p50: rank(0.5), p95: rank(0.95) }];
  }));
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true, options: {
      samples: { type: 'string', default: '20' },
      constrained: { type: 'boolean', default: false },
      history: { type: 'boolean', default: false }, empty: { type: 'boolean', default: false },
    },
  });
  const samples = Number(values.samples), { history, empty, constrained } = values;
  assert(!(history && empty), 'Choose --empty or --history, not both');
  assert(!constrained || empty, 'Use --constrained with --empty');
  assert(Number.isSafeInteger(samples) && samples > 0, 'Expected --samples <positive integer>');
  const repos = positionals.length ? positionals : ['.'];
  const reports = repos.map(repo => ({
    build: JSON.parse(readFileSync(join(repo, 'dist/build-info.json'), 'utf8')), rows: [],
  }));
  const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT || 'playwright-core');
  const { seedWorkspace } = await import('./refresh-bench.ts');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dailybot-browser-'));
  let browser;
  try {
    const { latest, ...fixture } = empty
      ? { latest: [], bots: 1, tasks: 0, calls: 0, constrained }
      : seedWorkspace(join(root, 'seed.sqlite'), 4000, 10, 'browser');
    browser = await chromium.launch({ headless: true });
    // Reverse the order on the second pass. Each block gets a fresh copy and one discarded warmup.
    const first = samples >= 4 ? Math.floor(samples / 2) : samples;
    const order = repos.map((_, index) => index);
    for (const size of [first, samples - first].filter(Boolean)) {
      for (const i of order) {
        await withHost(repos[i], root, empty, async base => {
          for (let n = -1; n < size; n++) {
            const row = await visit(browser, base, { latest, history, empty, constrained });
            if (n >= 0) reports[i].rows.push(row);
          }
        });
      }
      order.reverse();
    }
    for (const report of reports) report.summary = summarize(report.rows);
    console.log(JSON.stringify({ node: process.version, chromium: browser.version(), fixture, samples, history, empty, reports }, null, 2));
  } finally {
    try { await browser?.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
}

if (process.send) await serve();
else await main();
