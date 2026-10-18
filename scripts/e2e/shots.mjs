import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync } from 'node:fs';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const out = new URL('../../outputs/directions', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const base = new URL('../../docs/design/directions/', import.meta.url).href;
const viewports = { desktop: [1280, 720], wide: [1440, 900], phone: [390, 844] };
for (const dir of ['a-workspace', 'b-conversation']) {
  for (const [vp, [w, h]] of Object.entries(viewports)) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    for (const state of ['start', 'running', 'result', 'failed']) {
      await p.goto(`${base}${dir}.html?state=${state}&bots=4`);
      await p.waitForTimeout(150);
      await p.screenshot({ path: `${out}/${dir}-${state}-${vp}.png` });
    }
    if (vp === 'desktop') {
      for (const bots of [1, 10, 30]) {
        await p.goto(`${base}${dir}.html?state=result&bots=${bots}`);
        await p.waitForTimeout(150);
        if (dir === 'b-conversation') {
          await p.hover('.rail');
          await p.waitForTimeout(400);
        }
        await p.screenshot({ path: `${out}/${dir}-nav-${bots}-${vp}.png` });
      }
    }
    await ctx.close();
  }
}
await browser.close();
console.log('done');
