import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Design-token evidence: the app on a seeded isolated host at 1280 / 1920 / 375 in light and dark (chat, the assistant
// page, settings), and the Mac client's three local pages (desktop/electron/ui) in light and dark straight from the file system.
// Run it on the build before and after a token change and compare the files: the web shots must not differ.
// Usage: node scripts/e2e/shots-tokens.mjs <out dir>
const outDir = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const uiDir = new URL('../../desktop/electron/ui/', import.meta.url);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, shots: [], errors: {} };
const SCHEMES = ['light', 'dark'];
const APP = [
  ['desktop', { width: 1280, height: 720 }, SCHEMES],
  ['wide', { width: 1920, height: 1080 }, ['light']],
  ['phone', { width: 375, height: 812 }, SCHEMES],
];
const DESKTOP_PAGES = ['index', 'settings', 'update'];
// The settings window is 460×380 and the update window 440×400 (desktop/electron/src/windows.ts): one size close to both.
const DESKTOP_WINDOW = { width: 460, height: 400 };

async function shoot(ctx, name, url, ready, more) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(url);
  if (ready) await page.waitForSelector(ready);
  if (more) await more(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
  report.shots.push(name);
  if (errors.length) report.errors[name] = errors;
  await page.close();
}

for (const [width, viewport, schemes] of APP) {
  for (const scheme of schemes) {
    const ctx = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: 1 });
    await shoot(ctx, `app-chat-${width}-${scheme}`, base, '.chat-header');
    if (width !== 'wide') {
      // The assistant page (Design.md 入口清单) shows the panel cards, rows, round buttons and switches.
      await shoot(ctx, `app-assistant-${width}-${scheme}`, base, '.chat-header', async page => {
        await page.locator('.bot-heading').click();
        await page.waitForSelector('.panel-card');
      });
      // Settings → 通用 shows the dialog, settings rows, the segmented control and switches.
      await shoot(ctx, `app-settings-${width}-${scheme}`, `${base}/#settings/general`, '[role=dialog]');
    }
    await ctx.close();
  }
}

// The shell pages call window.dailybotShell, which a browser does not have: their scripts fail, the static page still renders.
for (const scheme of SCHEMES) {
  const ctx = await browser.newContext({ viewport: DESKTOP_WINDOW, colorScheme: scheme, deviceScaleFactor: 1 });
  for (const name of DESKTOP_PAGES) await shoot(ctx, `shell-${name}-${scheme}`, new URL(`${name}.html`, uiDir).href, 'main');
  await ctx.close();
}

writeFileSync(join(outDir, 'tokens-shots.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1));
await browser.close();
