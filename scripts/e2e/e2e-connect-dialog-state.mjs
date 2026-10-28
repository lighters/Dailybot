// Isolated component regression suite: synthetic keys, in-memory API, no product host or model calls.
// Run: node scripts/e2e/e2e-connect-dialog-state.mjs [output-directory]
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const outDir = resolve(process.argv[2] ?? '/tmp/dailybot-connect-dialog-state');
await mkdir(outDir, { recursive: true });
const baselineRef = process.env.DAILYBOT_CONNECT_DIALOG_BASELINE;
const baselineSource = baselineRef
  ? execFileSync('git', ['show', `${baselineRef}:web/src/ConnectModelDialog.tsx`], { encoding: 'utf8' })
  : undefined;
const harness = String.raw`
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ConnectModelDialog } from '/src/ConnectModelDialog.tsx';
import '/src/styles.css';
window.IS_REACT_ACT_ENVIRONMENT = true;
let root, state, calls, successes, closed, held, timers, sequence, now;
const originalTimeout = window.setTimeout.bind(window);
const originalClear = window.clearTimeout.bind(window);
const originalNow = Date.now;
let sources = [];
window.EventSource = class {
  static OPEN = 1;
  readyState = 1;
  handlers = {};
  constructor() { sources.push(this); }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  close() { sources = sources.filter(source => source !== this); }
};
window.setTimeout = (fn, delay, ...args) => {
  if (delay < 1000) return originalTimeout(fn, delay, ...args);
  const id = ++sequence;
  timers.set(id, { at: now + delay, fn: () => fn(...args) });
  return id;
};
window.clearTimeout = id => timers.delete(id) || originalClear(id);
Date.now = () => now;
const clone = value => structuredClone(value);
function fixture() {
  return {
    connections: [
      { providerId: 'deepseek', name: 'DeepSeek', status: 'disconnected', authTypes: [{ type: 'api_key' }] },
      { providerId: 'moonshotai-cn', name: 'Kimi', status: 'disconnected', authTypes: [{ type: 'api_key' }] },
      { providerId: 'oauth-demo', name: 'OAuth Demo', status: 'disconnected', authTypes: [{ type: 'oauth' }] },
    ],
    login: { status: 'idle' }, free: { available: true, status: 'disconnected' },
  };
}
function response(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => clone(data) };
}
window.fetch = async (url, options = {}) => {
  const body = options.body ? JSON.parse(options.body) : undefined;
  const call = { url, method: options.method ?? 'GET', body, signal: options.signal };
  calls.push(call);
  const hold = held.find(item => !item.call && item.url === url);
  if (hold) {
    hold.call = call;
    return new Promise(resolve => { hold.resolve = (data, status) => resolve(response(data, status)); });
  }
  if (url.endsWith('/login')) state.login = { status: 'pending', providerId: 'oauth-demo', message: '等待合成授权' };
  if (url.endsWith('/login/cancel')) state.login = { status: 'idle' };
  if (url.endsWith('/login/callback')) connect('oauth-demo');
  if (url.endsWith('/api-key')) connect(url.split('/')[4]);
  if (url.endsWith('/free/redeem')) state.free.status = 'connected';
  return response(clone(state));
};
function connect(id, status = 'connected') {
  state.connections.find(item => item.providerId === id).status = status;
  state.login = { status: 'connected', providerId: id };
}
const settle = async fn => act(async () => { if (fn) await fn(); });
const $ = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const assert = (condition, message) => { if (!condition) throw new Error(message); };
async function renderDialog(initial = false) {
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot($('#root'));
  await settle(() => root.render(<ConnectModelDialog initialState={initial ? clone(state) : undefined}
    resendTaskId="synthetic-task" onClose={() => { closed++; }}
    onConnected={(...args) => successes.push(args)} />));
  await settle();
}
async function mount(initial = false) {
  if (root) await settle(() => root.unmount());
  state = fixture(); calls = []; successes = []; closed = 0; held = [];
  timers = new Map(); sequence = 100000; now = originalNow();
  await renderDialog(initial);
}
async function reopen(initial = false) {
  if (root) await settle(() => root.unmount());
  await renderDialog(initial);
}
async function click(selector) { await settle(() => $(selector).click()); }
async function fill(selector, text) {
  await settle(() => {
    const node = $(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, text);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function submit(selector) {
  await settle(() => $(selector).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
}
async function advance(ms) {
  const end = now + ms;
  let count = 0;
  while ([...timers.values()].some(item => item.at <= end)) {
    if (++count > 1000) throw new Error('unbounded timers');
    const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
    now = timer.at; timers.delete(id); await settle(timer.fn);
  }
  now = end; await settle();
}
function hold(url) { const item = { url }; held.push(item); return item; }
async function release(item, data = clone(state), status = 200) {
  assert(item.resolve, 'expected request was not issued');
  await settle(() => item.resolve(data, status));
}
async function more() { await click('.connect-more-row:not(.connect-free-trigger)'); }
async function oauth() { await more(); await click('.connection-row:last-child .connection-actions button'); }
async function emit() {
  await settle(() => sources.forEach(source => source.handlers.events?.({
    data: JSON.stringify([{ seq: 1, type: 'settings.updated' }]),
  })));
}
const results = [];
async function test(name, fn) {
  try { await mount(); await fn(); results.push({ name, ok: true }); }
  catch (error) { results.push({ name, ok: false, error: error.message }); }
}
window.runConnectTests = async () => {
  await test('recommendation round trip never submits a hidden old key', async () => {
    await fill('.connect-key-row input', 'sk-synthetic-private-1234'); await more(); await click('.connect-back-btn');
    const input = $('.connect-key-row input');
    assert(Boolean(input.value.trim()) === !$('.connect-submit-btn').disabled, 'empty input has enabled submit');
    await submit('.connect-provider-body');
    const request = calls.find(call => call.url.endsWith('/api-key'));
    assert(!request || request.body.key === input.value.trim(), 'submitted value differs from visible input');
    assert(!document.body.textContent.includes('synthetic-private'), 'raw key leaked into page text');
    assert(!document.body.innerHTML.includes('sk-synthetic-private-1234'), 'raw key leaked into markup');
  });
  await test('arrow keys in password and invite inputs stay in the input', async () => {
    await fill('.connect-key-row input', 'sk-synthetic-1234');
    await click('.connect-free-trigger');
    for (const selector of ['.connect-key-row input', '.free-invite-form input']) {
      const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
      await settle(() => $(selector).dispatchEvent(event));
      assert(!event.defaultPrevented, 'input ArrowDown was consumed');
      assert($('.connect-provider-card.selected strong').textContent === 'DeepSeek', 'input switched provider');
    }
    await settle(() => $('.connect-provider-card.selected').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
    assert($('.connect-provider-card.selected strong').textContent === 'Kimi', 'service arrows no longer select');
  });
  await test('OAuth completes without settings events and reports success once', async () => {
    await oauth(); connect('oauth-demo'); await advance(2500);
    assert(successes.length === 1 && successes[0][0] === 'OAuth Demo', 'OAuth did not finish callback');
    assert(successes[0][1] === 'synthetic-task', 'resend id lost');
    await emit(); await advance(10000); assert(successes.length === 1, 'duplicate success');
  });
  await test('manual OAuth callback reports connected once', async () => {
    await oauth(); await click('.manual-auth summary');
    await fill('.manual-auth input', 'https://synthetic.invalid/callback');
    await click('.manual-auth button'); assert(successes.length === 1, 'manual callback missed success');
    await emit(); assert(successes.length === 1, 'manual callback duplicated success');
  });
  await test('API 200 without connected is not success', async () => {
    const item = hold('/api/models/connections/deepseek/api-key');
    await fill('.connect-key-row input', 'sk-synthetic'); await submit('.connect-provider-body');
    await release(item); assert(successes.length === 0, 'HTTP 200 incorrectly treated as connected');
  });
  await test('recommended API success is strict and once', async () => {
    await fill('.connect-key-row input', ' sk-synthetic '); await submit('.connect-provider-body');
    assert(successes.length === 1, 'API success callback missing');
    const request = calls.find(call => call.url.endsWith('/api-key'));
    assert(request.body.key === 'sk-synthetic' && request.body.verify === true, 'verification contract changed');
    await submit('.connect-provider-body'); assert(successes.length === 1, 'API callback repeated');
  });
  await test('all-services API key finishes exactly once', async () => {
    await more(); await click('.connection-row:first-child .api-key-details summary');
    await fill('.connection-row:first-child input', 'sk-synthetic');
    await submit('.connection-row:first-child form'); assert(successes.length === 1, 'list API callback missing');
    await emit(); assert(successes.length === 1, 'list API callback repeated');
  });
  await test('closing aborts key request and discards late success', async () => {
    const item = hold('/api/models/connections/deepseek/api-key');
    await fill('.connect-key-row input', 'sk-synthetic'); await submit('.connect-provider-body');
    await click('.connect-model-close'); connect('deepseek'); await release(item);
    assert(item.call.signal?.aborted && successes.length === 0 && closed === 1, 'late key result survived close');
  });
  await test('free redemption cannot start while API verification is busy', async () => {
    await click('.connect-free-trigger'); await fill('.free-invite-form input', 'synthetic');
    const item = hold('/api/models/connections/deepseek/api-key');
    await fill('.connect-key-row input', 'sk-synthetic'); await submit('.connect-provider-body');
    await submit('.free-invite-form');
    assert(!calls.some(call => call.url.endsWith('/free/redeem')), 'free redemption raced key verification');
    assert($('.connect-more-row:not(.connect-free-trigger)').disabled, 'more navigation is active while busy');
    await release(item, { error: 'SECRET upstream sk-synthetic', kind: 'auth', status: 401 }, 400);
    assert(!document.body.textContent.includes('SECRET upstream'), 'raw error leaked');
  });
  await test('free redemption blocks key/more and close discards late response', async () => {
    await click('.connect-free-trigger'); await fill('.free-invite-form input', 'synthetic');
    const item = hold('/api/models/free/redeem'); await submit('.free-invite-form');
    await fill('.connect-key-row input', 'sk-synthetic'); await submit('.connect-provider-body');
    assert(!calls.some(call => call.url.endsWith('/api-key')), 'key verification raced free redemption');
    assert($('.connect-more-row:not(.connect-free-trigger)').disabled, 'more navigation active during free redemption');
    await click('.connect-model-close'); state.free.status = 'connected'; await release(item);
    assert(successes.length === 0 && item.call.signal?.aborted, 'late free result survived close');
  });
  await test('free connected success is emitted once', async () => {
    await click('.connect-free-trigger'); await fill('.free-invite-form input', 'synthetic');
    await submit('.free-invite-form'); assert(successes.length === 1, 'free connected callback missing');
    await emit(); await advance(10000); assert(successes.length === 1, 'free callback repeated');
  });
  await test('OAuth polling has a finite expiry and ignores late connected', async () => {
    await oauth(); await advance(6 * 60000);
    assert(document.body.textContent.includes('过期'), 'expired OAuth has no user-visible state');
    const count = calls.length; connect('oauth-demo'); await advance(6 * 60000); await emit();
    assert(successes.length === 0, 'expired OAuth produced success');
    assert(calls.length <= count + 1, 'OAuth kept polling after expiry');
  });
  await test('switching page aborts OAuth poll and rejects delayed connected', async () => {
    await oauth(); const item = hold('/api/models'); await advance(2500);
    await click('.connect-back-btn'); connect('oauth-demo'); await release(item);
    await emit(); assert(successes.length === 0, 'old OAuth result survived navigation');
    assert(item.call.signal?.aborted, 'OAuth read not aborted');
  });
  await test('cancel aborts OAuth read and rejects delayed connected', async () => {
    await oauth(); const item = hold('/api/models'); await advance(2500);
    await click('.pending-login > button'); connect('oauth-demo'); await release(item);
    await emit(); assert(successes.length === 0, 'cancelled OAuth reported success');
  });
  await test('stale event refresh cannot overwrite newer action state', async () => {
    const item = hold('/api/models'); await emit();
    const stale = clone(state); await oauth(); await release(item, stale);
    assert($('.pending-login'), 'old event read overwrote pending OAuth');
  });
  await test('unmount discards delayed OAuth start', async () => {
    await more(); const item = hold('/api/models/connections/oauth-demo/login');
    await click('.connection-row:last-child .connection-actions button');
    await settle(() => root.unmount()); root = null; connect('oauth-demo'); await release(item);
    assert(successes.length === 0 && item.call.signal?.aborted, 'unmounted OAuth result survived');
  });
  await test('pending manual callback keeps polling after accepted response', async () => {
    await oauth(); await click('.manual-auth summary');
    await fill('.manual-auth input', 'https://synthetic.invalid/callback');
    const item = hold('/api/models/connections/oauth-demo/login/callback');
    await click('.manual-auth button'); await release(item, { accepted: true }, 202);
    assert(successes.length === 0, 'callback acceptance treated as connected');
    connect('oauth-demo'); await advance(2500);
    assert(successes.length === 1, 'accepted callback did not continue OAuth polling');
  });
  await test('OAuth failed or needs_reauth never reports connected', async () => {
    await oauth(); connect('oauth-demo', 'needs_reauth');
    state.login.status = 'failed'; state.login.message = '合成授权失败'; await advance(2500);
    assert(successes.length === 0, 'needs_reauth treated as connected');
    const count = calls.length; await advance(10000);
    assert(calls.length === count && document.body.textContent.includes('合成授权失败'), 'failed OAuth kept polling');
  });
  await test('OAuth deadline aborts an in-flight poll and rejects its late connected', async () => {
    await oauth(); const item = hold('/api/models'); await advance(2500);
    await advance(5 * 60000); connect('oauth-demo'); await release(item);
    assert(item.call.signal?.aborted && successes.length === 0, 'expired in-flight OAuth reported connected');
  });
  await test('closing rejects an in-flight OAuth poll and duplicate close', async () => {
    await oauth(); const item = hold('/api/models'); await advance(2500);
    await click('.connect-model-close'); await click('.connect-model-close');
    connect('oauth-demo'); await release(item); await advance(10000);
    assert(item.call.signal?.aborted && successes.length === 0 && closed === 1, 'closed OAuth reported connected');
  });
  await test('another service replaces OAuth without accepting old success', async () => {
    await oauth(); const item = hold('/api/models'); await advance(2500);
    await click('.connection-row:first-child .api-key-details summary');
    await fill('.connection-row:first-child input', 'sk-synthetic');
    await submit('.connection-row:first-child form'); connect('oauth-demo'); await release(item);
    assert(item.call.signal?.aborted, 'old OAuth read was not aborted');
    assert(successes.length === 1 && successes[0][0] === 'DeepSeek', 'old service emitted success');
  });
  await test('OAuth cancel interrupts an in-flight manual callback', async () => {
    await oauth(); await click('.manual-auth summary');
    await fill('.manual-auth input', 'https://synthetic.invalid/callback');
    const item = hold('/api/models/connections/oauth-demo/login/callback'); await click('.manual-auth button');
    await click('.pending-login > button'); connect('oauth-demo'); await release(item);
    assert(item.call.signal?.aborted && successes.length === 0, 'cancel did not interrupt manual callback');
    assert(calls.some(call => call.url.endsWith('/login/cancel')), 'cancel never reached API');
  });
  await test('all-services close aborts key verification and ignores late success', async () => {
    await more(); await click('.connection-row:first-child .api-key-details summary');
    await fill('.connection-row:first-child input', 'sk-synthetic');
    const item = hold('/api/models/connections/deepseek/api-key'); await submit('.connection-row:first-child form');
    await click('.connect-model-close'); connect('deepseek'); await release(item);
    assert(item.call.signal?.aborted && successes.length === 0, 'list key survived close');
  });
  await test('free redemption requires connected and permits retry after failure', async () => {
    await click('.connect-free-trigger'); await fill('.free-invite-form input', 'synthetic');
    const item = hold('/api/models/free/redeem'); await submit('.free-invite-form'); await release(item);
    assert(successes.length === 0, 'free HTTP 200 treated as connected');
    await submit('.free-invite-form'); assert(successes.length === 1, 'free retry remained blocked');
  });
  await test('reopening resumes backend pending OAuth and reports its provider once', async () => {
    await oauth(); await click('.connect-model-close'); await reopen();
    assert(state.login.status === 'pending', 'closing cancelled the backend login fixture');
    const reads = calls.filter(call => call.url === '/api/models').length;
    await advance(2500);
    assert(calls.filter(call => call.url === '/api/models').length > reads, 'reopened pending login did not poll');
    assert($('.pending-login'), 'reopened pending login has no authorization controls');
    connect('oauth-demo'); await advance(2500);
    assert(successes.length === 1 && successes[0][0] === 'OAuth Demo'
      && successes[0][1] === 'synthetic-task', 'resumed OAuth did not report the matching provider and task');
    assert(calls.filter(call => call.url.endsWith('/login')).length === 1, 'reopening started a duplicate login');
    await emit(); await advance(10000); assert(successes.length === 1, 'resumed OAuth reported success twice');
  });
  await test('initial connected login is displayed without adoption or success', async () => {
    await oauth(); await click('.connect-model-close'); connect('oauth-demo'); await reopen();
    const count = calls.length; await advance(6 * 60000); await emit();
    assert(successes.length === 0, 'initial connected state triggered onConnected');
    assert(calls.length === count + 1, 'initial connected state started polling');
  });
  await test('resumed pending OAuth expires and does not re-adopt on settings refresh', async () => {
    await oauth(); await click('.connect-model-close'); await reopen();
    await advance(6 * 60000);
    assert(document.body.textContent.includes('过期'), 'resumed OAuth did not expire');
    await emit(); const count = calls.length; connect('oauth-demo'); await advance(6 * 60000);
    assert(successes.length === 0 && calls.length === count, 'settings refresh restarted expired OAuth');
  });
  await test('closing resumed OAuth aborts its read and rejects late connected', async () => {
    await oauth(); await click('.connect-model-close'); await reopen();
    const item = hold('/api/models'); await advance(2500);
    await click('.connect-model-close'); connect('oauth-demo'); await release(item);
    assert(item.call.signal?.aborted && successes.length === 0, 'closed resumed OAuth accepted a late result');
  });
  await test('pending initialState uses the same bounded OAuth recovery', async () => {
    await oauth(); await click('.connect-model-close'); await reopen(true);
    connect('oauth-demo'); await advance(2500);
    assert(successes.length === 1 && successes[0][0] === 'OAuth Demo', 'pending initialState was not recovered');
  });
  await mount(true);
  return results;
};
window.connectHarnessReady = true;
`;
const server = await createServer({
  configFile: false,
  root: resolve('web'),
  server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'connect-dialog-state-harness',
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url !== '/__connect_state') return next();
        res.setHeader('content-type', 'text/html');
        res.end('<meta name="viewport" content="width=device-width,initial-scale=1">'
          + '<div id="root"></div><script type="module" src="/__connect_state.tsx"></script>');
      });
    },
    resolveId(id) { if (id === '/__connect_state.tsx') return resolve('web/__connect_state.tsx'); },
    load(id) {
      if (id === resolve('web/__connect_state.tsx')) return harness;
      if (baselineSource && id === resolve('web/src/ConnectModelDialog.tsx')) return baselineSource;
    },
  }],
});
try {
  await server.listen();
  const address = server.httpServer.address();
  const url = `http://127.0.0.1:${address.port}/__connect_state`;
  const browserCode = `
const task = await taskSpace('dailybot-connect-dialog-state');
const page = task.page('p1');
await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
await page.goto(${JSON.stringify(url)});
await page.waitForFunction(async () => {
  if (window.connectHarnessReady) return true;
  try { await import('/__connect_state.tsx'); }
  catch (error) { window.connectHarnessError = error.message; return true; }
  return Boolean(window.connectHarnessReady);
});
const harnessError = await page.evaluate(() => window.connectHarnessError);
if (harnessError) throw new Error(harnessError);
const results = await page.evaluate(() => window.runConnectTests());
console.log('CONNECT_RESULTS=' + JSON.stringify(results));
for (const width of [1280, 1920, 375]) {
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: width === 375 ? 812 : 900,
    deviceScaleFactor: 1, mobile: width === 375 });
  await page.screenshot({ path: ${JSON.stringify(outDir)} + '/connect-state-' + width + '.png' });
}
await task.finish({ keep: [] });
`;
  const child = spawn('ego-browser', ['nodejs'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; process.stdout.write(chunk); });
  child.stderr.on('data', chunk => { output += chunk; process.stderr.write(chunk); });
  child.stdin.end(browserCode);
  const code = await new Promise(resolveExit => child.on('exit', resolveExit));
  const match = /CONNECT_RESULTS=(\[[^\n]+\])/u.exec(output);
  const results = match ? JSON.parse(match[1]) : [];
  await writeFile(resolve(outDir, 'results.json'), JSON.stringify(results, null, 2));
  for (const item of results) console.log(`${item.ok ? 'PASS' : 'FAIL'}: ${item.name}${item.error ? ` — ${item.error}` : ''}`);
  if (code !== 0 || !results.length || results.some(item => !item.ok)) process.exitCode = 1;
} finally {
  await server.close();
}
