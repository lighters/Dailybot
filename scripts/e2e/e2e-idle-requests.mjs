import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Requests an idle chat makes while the event stream is connected: only the safety poll should run.
const [out, label = 'run'] = process.argv.slice(2);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const IDLE_MS = 65_000;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
await page.goto(base);
await page.waitForSelector('#chat-composer');
await page.waitForTimeout(3_000);
const counts = {};
page.on('request', request => {
  const path = new URL(request.url()).pathname.replace(/[0-9a-f-]{36}/gu, ':id');
  if (path.startsWith('/api/') && path !== '/api/events') counts[path] = (counts[path] ?? 0) + 1;
});
await page.waitForTimeout(IDLE_MS);
await browser.close();
const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
writeFileSync(`${out}/idle-requests-${label}.json`, `${JSON.stringify({ idleMs: IDLE_MS, total, counts }, null, 2)}\n`);
console.log(JSON.stringify({ total, counts }));
