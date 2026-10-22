import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// A menu opened from the keyboard puts focus on its first item, and Escape puts it back on the button that opened it:
// the composer's + menu and the account menu (whose items sit before its button, so Tab alone never reached them).
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
await page.addInitScript(main => {
  localStorage.setItem('dailybot.onboarding.completed', 'true');
  localStorage.setItem('dailybot.selected', main);
}, seed.main);
const focused = () => page.evaluate(() => ({
  role: document.activeElement?.getAttribute('role'),
  label: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim().slice(0, 12),
}));
const results = {};
const failures = [];
for (const [menu, trigger] of [['composer', '添加资料、常用任务或交给助手'], ['account', '账户与设置']]) {
  await page.goto(base);
  await page.waitForSelector('.bot-item');
  await page.focus(`[aria-haspopup="menu"][aria-label^="${trigger}"]`);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  const opened = await focused();
  // An Escape that ends an input method's composition leaves the menu open.
  await page.evaluate(() => {
    const ime = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true });
    (document.activeElement ?? document.body).dispatchEvent(ime);
  });
  results[`${menu}-ime`] = await page.locator('[role="menu"]:not([hidden])').count();
  if (results[`${menu}-ime`] !== 1) failures.push(`${menu}-ime`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const closed = await focused();
  results[menu] = { opened, closed };
  if (opened.role !== 'menuitem' || !closed.label?.startsWith(trigger)) failures.push(menu);
}
// The + menu's 交给助手 and 常用任务 open tools the keyboard lands in, and Escape brings it back to the +.
for (const [item, tool] of [['交给助手', '.delegation-picker'], ['常用任务', '.starter-chips']]) {
  await page.goto(base);
  await page.waitForSelector('.bot-item');
  await page.focus('.composer-plus');
  await page.keyboard.press('Enter');
  await page.locator('[role="menuitem"]', { hasText: item }).focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const inside = await page.evaluate(selector => Boolean(document.activeElement?.closest(selector)), tool);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const back = await focused();
  results[item] = { inside, back };
  if (!inside || !back.label?.startsWith('添加资料')) failures.push(item);
}
// Closing the 交给助手 form with its ✕ from the keyboard also goes back to the +.
await page.focus('.composer-plus');
await page.keyboard.press('Enter');
await page.locator('[role="menuitem"]', { hasText: '交给助手' }).focus();
await page.keyboard.press('Enter');
await page.focus('[aria-label="关闭协作选择"]');
await page.keyboard.press('Enter');
await page.waitForTimeout(200);
results.pickerClose = await focused();
if (!results.pickerClose.label?.startsWith('添加资料')) failures.push('pickerClose');
// The right panel opened from its entry (Design.md 入口清单) takes the keyboard, and Escape gives it back to the entry.
for (const [panel, entry] of [['assistant', '.bot-heading'], ['results', '.rail-results']]) {
  await page.goto(base);
  await page.waitForSelector('.bot-item');
  await page.focus(entry);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.side-panel');
  await page.waitForTimeout(200);
  const inside = await page.evaluate(() => Boolean(document.activeElement?.closest('.side-panel')));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.side-panel', { state: 'detached' });
  const back = await page.evaluate(selector => document.activeElement?.matches(selector) ?? false, entry);
  results[`panel-${panel}`] = { inside, back };
  if (!inside || !back) failures.push(`panel-${panel}`);
}
// On a phone 成果 opens from the drawer, which closes behind it: closing the panel lands on the heading, not in the
// off-screen drawer.
const phone = await (await browser.newContext({ viewport: { width: 375, height: 812 } })).newPage();
await phone.addInitScript(main => {
  localStorage.setItem('dailybot.onboarding.completed', 'true');
  localStorage.setItem('dailybot.selected', main);
}, seed.main);
await phone.goto(base);
await phone.waitForSelector('.bot-item', { state: 'attached' });
await phone.click('.mobile-menu');
await phone.click('.rail-results');
await phone.waitForSelector('.side-panel');
await phone.waitForTimeout(400);
await phone.keyboard.press('Escape');
await phone.waitForSelector('.side-panel', { state: 'detached' });
results.phonePanel = await phone.evaluate(() => document.activeElement?.className);
if (!String(results.phonePanel).includes('bot-heading')) failures.push('phonePanel');
await browser.close();
writeFileSync(`${out}/menu-keyboard-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
