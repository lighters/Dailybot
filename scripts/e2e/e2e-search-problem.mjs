import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Settings → 连接 → 联网搜索 when the last search's key was rejected. A real key cannot be used here, so the
// browser is given the host's own answer with a problem filled in (the host's wording; see web-search.ts).
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const problem = '搜索服务拒绝了这个密钥（密钥无效或已过期）';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const viewports = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1080 }],
  ['phone', { width: 375, height: 812 }],
];
for (const [name, viewport] of viewports) {
  const page = await (await browser.newContext({ viewport })).newPage();
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.route('**/api/search', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const real = await (await route.fetch()).json();
    await route.fulfill({ json: { ...real, current: { provider: 'tavily', name: 'Tavily' }, problem } });
  });
  await page.goto(`${base}/#settings/connections`);
  const warning = page.locator('.settings-warning', { hasText: '上次搜索失败' });
  await warning.waitFor();
  await warning.scrollIntoViewIfNeeded();
  const style = await warning.evaluate(node => {
    const computed = getComputedStyle(node);
    return { color: computed.color, fontSize: computed.fontSize };
  });
  await page.screenshot({ path: `${out}/search-problem-${name}-20261021.png` });
  results[name] = { text: await warning.textContent(), ...style };
}
await browser.close();
writeFileSync(`${out}/search-problem-e2e-20261021.json`, `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results));
