import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Direction C step 2 (presence) mock: three variants at 1280 / 375 / 1920, hover, reduced motion and the state board. No host needed.
// Usage: node scripts/e2e/shots-presence.mjs
const out = new URL('../../outputs/presence-20261021', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const page = new URL('../../docs/design/directions/c2-presence.html', import.meta.url).href;
const desktop = [1280, 720];
const phone = [375, 812];
const shots = [
  ['idle-desktop', 'state=idle', desktop],
  ['idle-phone', 'state=idle', phone],
  ...['avatar', 'line', 'slim'].flatMap(v => [[`${v}-desktop`, `variant=${v}`, desktop], [`${v}-phone`, `variant=${v}`, phone]]),
  ['avatar-wide', 'variant=avatar', [1920, 1080]],
  ['avatar-hover-header-desktop', 'variant=avatar&hover=header', desktop],
  ['avatar-hover-rail-desktop', 'variant=avatar&hover=rail', desktop],
  ['line-hover-header-desktop', 'variant=line&hover=header', desktop],
  ['avatar-reduced-motion-desktop', 'variant=avatar', desktop, { reducedMotion: 'reduce' }],
  ['board', 'view=board', [1180, 900], { fullPage: true }],
];
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const errors = [];
for (const [name, query, [width, height], options = {}] of shots) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    reducedMotion: options.reducedMotion ?? 'no-preference',
  });
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(`${name}: ${e}`));
  // motion=pause freezes the breathing ring at its brightest so every screenshot shows the same frame.
  await p.goto(`${page}?${query}&motion=pause`);
  await p.waitForTimeout(200);
  await p.screenshot({ path: `${out}/${name}.png`, fullPage: Boolean(options.fullPage) });
  await ctx.close();
}
await browser.close();
if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`done: ${shots.length} screenshots in ${out}`);
