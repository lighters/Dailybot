import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Issue #27 direction mock (docs/design/directions/connect.html): A, a connect card inside the task, in each state;
// B, a wizard inside 设置 → 连接. 1280 / 375 / 1920. No host needed. Usage: node scripts/e2e/shots-connect.mjs [out dir]
const out = process.argv[2] ?? new URL('../../outputs/connect-directions-20261024', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const page = new URL('../../docs/design/directions/connect.html', import.meta.url).href;
const desktop = [1280, 720];
const phone = [375, 812];
const wide = [1920, 1080];
const shots = [
  ['a-start-desktop', 'dir=a&state=start', desktop],
  ['a-start-phone', 'dir=a&state=start', phone],
  ['a-start-wide', 'dir=a&state=start', wide],
  ['a-identity-desktop', 'dir=a&state=identity', desktop],
  ['a-identity-phone', 'dir=a&state=identity', phone],
  ['a-scope-desktop', 'dir=a&state=scope', desktop],
  ['a-verify-desktop', 'dir=a&state=verify', desktop],
  ['a-done-desktop', 'dir=a&state=done', desktop],
  ['a-done-phone', 'dir=a&state=done', phone],
  ['a-expired-desktop', 'dir=a&state=expired', desktop],
  ['a-missing-desktop', 'dir=a&state=missing', desktop],
  ['a-changed-desktop', 'dir=a&state=changed', desktop],
  ['b-wizard-desktop', 'dir=b', desktop],
  ['b-wizard-phone', 'dir=b', phone],
];
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const errors = [];
for (const [name, query, [width, height]] of shots) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme: 'light' });
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(`${name}: ${e}`));
  await p.goto(`${page}?${query}`);
  await p.waitForTimeout(200);
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (overflow > 0) errors.push(`${name}: horizontal overflow ${overflow}px`);
  await p.screenshot({ path: `${out}/${name}.png` });
  await ctx.close();
}
await browser.close();
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`${shots.length} shots in ${out}`);
