import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// G10 B1: a request named three assistants and ended after the first; the chat names the two that never started.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
for (const [name, width, height] of [['desktop', 1280, 720], ['wide', 1920, 1080], ['phone', 375, 812]]) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(main => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', main);
  }, seed.main);
  await page.goto(base);
  const queue = page.locator('.delegation-queue');
  await queue.waitFor();
  await page.locator('.message', { hasText: seed.prompt }).first().evaluate(node => node.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(300);
  const text = await queue.innerText();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/delegation-queue-${name}-20261022.png` });
  results[name] = { text, cards: await page.locator('.delegation-card').count(), overflow, errors };
  if (text !== '没有开始：小会、小核' || overflow > 0 || errors.length) failures.push(name);
}
await browser.close();
writeFileSync(`${out}/delegation-queue-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
