import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Palette direction mock (docs/design/directions/palette.html): the current palette and three brighter ones, each as the
// chat screen and the controls sheet, in light and dark. No host needed. Usage: node scripts/e2e/shots-palette.mjs [out dir]
const out = process.argv[2] ?? new URL('../../outputs/palette-20261021', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const page = new URL('../../docs/design/directions/palette.html', import.meta.url).href;
const PALETTES = ['current', 'a', 'b', 'c'];
const VIEWS = { chat: { width: 1280, height: 720 }, controls: { width: 1280, height: 640 } };
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const errors = [];
for (const palette of PALETTES) {
  for (const theme of ['light', 'dark']) {
    for (const [view, viewport] of Object.entries(VIEWS)) {
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: theme });
      const p = await ctx.newPage();
      p.on('pageerror', e => errors.push(`${palette}-${view}-${theme}: ${e}`));
      await p.goto(`${page}?palette=${palette}&theme=${theme}&view=${view}`);
      await p.waitForTimeout(200);
      await p.screenshot({ path: `${out}/${palette}-${view}-${theme}.png` });
      await ctx.close();
    }
  }
}
await browser.close();
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`${PALETTES.length * 4} 张截图已写到 ${out}`);
