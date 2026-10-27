import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R7-02 direction C (branch): a reply's 动态 card shows each item with its source, and its two buttons start a quoted
// message without sending anything. Seed: seed.mts, then seed-digest.mts <dir>, whose JSON is the first argument.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
for (const [name, width, height] of [['1280', 1280, 800], ['1920', 1920, 1080], ['375', 375, 812]]) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(botId => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', botId);
  }, seed.botId);
  await page.goto(base);
  await page.locator('.digest-card').waitFor();
  await page.locator('.digest-card').scrollIntoViewIfNeeded();
  const items = await page.locator('.digest-item .digest-title').allInnerTexts();
  const sources = await page.locator('.digest-source').allInnerTexts();
  const basis = await page.locator('.digest-basis').innerText();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/digest-${name}.png` });
  // What is already typed stays; each button adds its line after it.
  await page.fill('#chat-composer', '先说一句');
  await page.locator('.digest-item').nth(1).getByRole('button', { name: /^少一点这类/u }).click();
  const draft = await page.locator('#chat-composer').inputValue();
  const focused = await page.evaluate(() => document.activeElement?.id ?? '');
  const quoted = await page.locator('.composer-quote').isVisible();
  const asked = await (await fetch(`${base}/api/bots/${seed.botId}/chat`)).json();
  results[name] = { items, sources, basis, overflow, draft, focused, quoted, messages: asked.messages.length, errors };
  if (items.length !== 2 || !sources[0]?.includes('本次读过原文') || !sources[1]?.includes('转述 · 未核实')
    || basis !== '按 10/24 的偏好生成' || overflow > 0
    || !quoted || focused !== 'chat-composer'
    || draft !== '先说一句\n以后动态里少一点「Agent 实践」这类内容' || errors.length) {
    failures.push(name);
  }
  if (name === '1280') await page.screenshot({ path: `${out}/digest-less-like-1280.png` });
  await page.context().close();
}
// The buttons only fill the composer: nothing was sent.
results.sentNothing = Object.values(results).every(result => result.messages === results['1280'].messages);
if (!results.sentNothing) failures.push('sent');
await browser.close();
writeFileSync(`${out}/digest-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ failures }));
if (failures.length) process.exit(1);
