import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Settings → 联网搜索 when the last search's key was rejected. A real key cannot be used here, so the
// browser is given the host's own GET /api/search answer with a fault-injected `problem` (the host's wording; see web-search.ts).
const out = process.argv[2];
if (!out) {
  console.error('用法：e2e-search-problem.mjs <outDir>');
  process.exit(2);
}
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const problem = '搜索服务拒绝了这个密钥（密钥无效或已过期）';
const results = {};
const failures = [];
const viewports = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1080 }],
  ['phone', { width: 375, height: 812 }],
];

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
try {
  for (const [name, viewport] of viewports) {
    const context = await browser.newContext({ viewport });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
      // Fault-injected GET /api/search projection only (no real search key is stored or sent).
      await page.route('**/api/search', async route => {
        if (route.request().method() !== 'GET') return route.continue();
        const real = await (await route.fetch()).json();
        await route.fulfill({ json: { ...real, current: { provider: 'tavily', name: 'Tavily' }, problem } });
      });
      await page.goto(`${base}/#settings/search`);
      const warning = page.locator('.settings-warning', { hasText: '上次搜索失败' });
      await warning.waitFor();
      await warning.scrollIntoViewIfNeeded();
      const style = await warning.evaluate(node => {
        const computed = getComputedStyle(node);
        return { color: computed.color, fontSize: computed.fontSize };
      });
      const text = (await warning.textContent()) ?? '';
      const hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: `${out}/search-problem-${name}-20261021.png` });
      results[name] = { text, ...style, hScroll, errors };
      if (!text.includes(problem)) failures.push(`${name}: missing problem copy`);
      if (parseFloat(style.fontSize) < 11) failures.push(`${name}: fontSize too small (${style.fontSize})`);
      if (hScroll > 0) failures.push(`${name}: horizontal scroll (${hScroll})`);
      if (errors.length) failures.push(`${name}: page/console errors`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  writeFileSync(`${out}/search-problem-e2e-20261021.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
}
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
