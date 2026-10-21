import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Direction C step 3 mock (result card actions): every variant at 1280 and 375, the open menu, the board, dark mode.
const [out] = process.argv.slice(2);
const page = new URL('../../docs/design/directions/c3-result-actions.html', import.meta.url).href;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const shots = [];
for (const variant of ['now', 'more', 'intent', 'hover']) {
  for (const [name, width] of [['desktop', 1280], ['phone', 375]]) {
    shots.push([`${variant}-${name}`, `?variant=${variant}`, width, 'light']);
  }
}
shots.push(['more-menu-desktop', '?variant=more&menu=1', 1280, 'light']);
shots.push(['more-menu-phone', '?variant=more&menu=1', 375, 'light']);
shots.push(['board', '?view=board', 1500, 'light']);
shots.push(['board-dark', '?view=board', 1500, 'dark']);
const overflow = {};
for (const [name, query, width, colorScheme] of shots) {
  const tab = await browser.newPage({ viewport: { width, height: 860 }, colorScheme });
  await tab.goto(`${page}${query}`);
  overflow[name] = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await tab.screenshot({ path: `${out}/result-actions-${name}.png`, fullPage: name.startsWith('board') });
  await tab.close();
}
await browser.close();
console.log(JSON.stringify(overflow));
