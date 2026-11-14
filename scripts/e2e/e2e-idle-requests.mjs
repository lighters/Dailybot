import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Requests an idle chat makes while the event stream is connected: only the 30s safety poll should run,
// context/inbox/steps reads must stay 0, and revisiting the window with no unread results must add 0 requests.
const [out, label = 'run'] = process.argv.slice(2);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const IDLE_MS = 65_000;
const MAX_TOTAL_IDLE = 18;
const MAX_PER_ENDPOINT = 3;
const SAFETY_POLL_PATHS = new Set([
  '/api/bots',
  '/api/status',
  '/api/groups',
  '/api/pending',
  '/api/goals',
  '/api/bots/:id/chat',
]);

mkdirSync(out, { recursive: true });
const errors = [];
const failures = [];
const counts = {};
const revisitCounts = {};
let sseOpened = false;

const normalize = url => new URL(url).pathname.replace(/[0-9a-f-]{36}/gu, ':id');

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    const page = await ctx.newPage();
    page.on('pageerror', err => errors.push(String(err)));
    page.on('response', res => {
      if (new URL(res.url()).pathname === '/api/events' && res.status() === 200) sseOpened = true;
    });
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.waitForSelector('#chat-composer');
    await page.waitForTimeout(3_000);

    let phase = 'idle';
    page.on('request', request => {
      const path = normalize(request.url());
      if (!path.startsWith('/api/') || path === '/api/events') return;
      const target = phase === 'idle' ? counts : revisitCounts;
      target[path] = (target[path] ?? 0) + 1;
    });

    await page.waitForTimeout(IDLE_MS);

    // Negative check: returning to an idle chat without unseen plan results must not fire /api/inbox, /seen, or context reads.
    phase = 'revisit';
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForTimeout(2_000);
  } finally {
    await ctx.close();
  }
} finally {
  await browser.close();
}

const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
const revisitTotal = Object.values(revisitCounts).reduce((sum, n) => sum + n, 0);

if (!sseOpened) failures.push('sse-did-not-connect');
if (total === 0) failures.push('no-safety-poll-observed');
if (total > MAX_TOTAL_IDLE) failures.push(`idle-total-exceeded:${total}>${MAX_TOTAL_IDLE}`);
for (const [path, count] of Object.entries(counts)) {
  if (!SAFETY_POLL_PATHS.has(path)) failures.push(`unexpected-idle-endpoint:${path}:${count}`);
  else if (count > MAX_PER_ENDPOINT) failures.push(`endpoint-exceeded:${path}:${count}>${MAX_PER_ENDPOINT}`);
}
if (revisitTotal > 0) failures.push(`revisit-triggered-extra-requests:${JSON.stringify(revisitCounts)}`);
if (errors.length) failures.push(`pageerror:${errors.length}`);

const report = { idleMs: IDLE_MS, sseOpened, total, counts, revisitTotal, revisitCounts, errors, failures };
writeFileSync(`${out}/idle-requests-${label}.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report));
if (failures.length) process.exit(1);
