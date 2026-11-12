import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Design.md 快捷键 in the page: ⌘B toggles the desktop rail and opens the modal phone drawer; Escape closes that drawer.
// ⌘K opens the rail/drawer from the page and focuses its search,
// ⌘N opens 新建助手, ⌘F the chat's find bar, ⌘, settings. Nothing fires while an input method composes or a
// dialog is open, and Ctrl+B is left to text fields on a Mac. Headless Chromium hands ⌘N and ⌘, to the page;
// a desktop Chrome or Safari keeps them (Design.md). Usage: node e2e-shortcuts.mjs <out dir>; exits 1 on a failure.
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const check = (rule, ok, detail) => {
  results[rule] = detail;
  if (!ok) failures.push(rule);
};
// The page decides Mac or not from the user agent; pin it so the run does not depend on the machine.
const MAC_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36';
const SETTLE_MS = 400;

async function open(viewport, colorScheme) {
  const context = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: 1, userAgent: MAC_AGENT });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('e2e-started')) {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.removeItem('dailybot.rail');
      sessionStorage.setItem('e2e-started', '1');
    }
  });
  await page.goto(base);
  await page.locator('.bot-item').first().waitFor({ state: 'attached' });
  await page.locator('#chat-composer').waitFor();
  return { context, page, errors };
}
const expanded = page => page.locator('nav.sidebar').evaluate(nav => nav.classList.contains('expanded'));
const drawerOpen = page => page.locator('nav.sidebar').evaluate(nav => nav.classList.contains('open'));
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
// What an input method sends while composing: the page must leave these alone.
const composing = (page, init) => page.evaluate(({ keyCode, ...event }) => {
  const press = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, metaKey: true, ...event });
  // keyCode is not part of KeyboardEventInit; an input method's 229 is set on the event itself.
  if (keyCode !== undefined) Object.defineProperty(press, 'keyCode', { get: () => keyCode });
  window.dispatchEvent(press);
}, init);
// The two ways an input method's Escape arrives, sent to the focused field.
const imeEscape = page => page.evaluate(() => {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }));
  const ime = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  Object.defineProperty(ime, 'keyCode', { get: () => 229 });
  target.dispatchEvent(ime);
});

for (const [name, viewport, scheme] of [
  ['desktop', { width: 1280, height: 720 }, 'light'],
  ['wide', { width: 1920, height: 1080 }, 'light'],
  ['desktop-dark', { width: 1280, height: 720 }, 'dark'],
]) {
  const { context, page, errors } = await open(viewport, scheme);
  await page.locator('#chat-composer').click();
  const before = await expanded(page);
  await page.keyboard.press('Meta+B');
  const afterB = await expanded(page);
  const remembered = await page.evaluate(() => localStorage.getItem('dailybot.rail'));
  const composerKept = await page.locator('#chat-composer').inputValue();
  await page.waitForTimeout(SETTLE_MS);
  await page.screenshot({ path: `${out}/shortcuts-rail-${name}.png` });
  await page.keyboard.press('Meta+B');
  check(`${name}-cmd-b`, !before && afterB && remembered === 'expanded' && !(await expanded(page)) && composerKept === '',
    { before, afterB, remembered, afterSecond: await expanded(page), composerKept });

  await composing(page, { key: 'b', isComposing: true });
  await composing(page, { key: 'b', keyCode: 229 });
  await page.keyboard.press('Control+B');
  check(`${name}-ime-and-ctrl`, !(await expanded(page)), { expanded: await expanded(page) });
  // A held key repeats; only the first press counts.
  await composing(page, { key: 'b', repeat: true });
  check(`${name}-repeat`, !(await expanded(page)), { expanded: await expanded(page) });
  // An open menu keeps the keyboard, as a dialog does.
  const beforeMenu = await expanded(page);
  await page.locator('.account [aria-haspopup]').click();
  await page.locator('.account-menu').waitFor();
  await page.keyboard.press('Meta+B');
  const underMenu = await expanded(page);
  await page.keyboard.press('Escape');
  await page.locator('.account-menu').waitFor({ state: 'detached' });
  check(`${name}-menu-open`, underMenu === beforeMenu, { beforeMenu, underMenu });

  await page.keyboard.press('Meta+K');
  await page.waitForFunction(() => document.activeElement?.classList.contains('rail-search'));
  check(`${name}-cmd-k`, await expanded(page), { expanded: await expanded(page) });
  await page.screenshot({ path: `${out}/shortcuts-search-${name}.png` });
  await page.keyboard.press('Meta+B');

  await page.keyboard.press('Meta+N');
  const create = page.locator('[aria-modal="true"][aria-labelledby="create-title"]');
  await create.waitFor();
  await page.keyboard.press('Meta+B');
  const ignoredUnderDialog = !(await expanded(page));
  await page.keyboard.press('Escape');
  await create.waitFor({ state: 'detached' });
  check(`${name}-cmd-n`, ignoredUnderDialog, { ignoredUnderDialog });

  await page.keyboard.press('Meta+F');
  const find = page.locator('.chat-find');
  await find.waitFor();
  const findFocused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === '查找内容');
  // An Escape that ends an input method's composition in the find bar closes nothing.
  await imeEscape(page);
  const keptWhileComposing = (await find.count()) === 1;
  await page.keyboard.press('Escape');
  await find.waitFor({ state: 'detached' });
  check(`${name}-cmd-f`, findFocused && keptWhileComposing, { findFocused, keptWhileComposing });

  await page.keyboard.press('Meta+,');
  await page.locator('.settings-dialog').waitFor();
  const hash = await page.evaluate(() => location.hash);
  await page.keyboard.press('Escape');
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  check(`${name}-cmd-comma`, hash === '#settings/general', { hash });

  // ⌘N belongs to the 新建助手 item of the rail's 新建 menu.
  await page.locator('.rail-new').click();
  const hints = await page.evaluate(() => ({
    toggle: document.querySelector('.rail-toggle')?.getAttribute('aria-keyshortcuts'),
    create: document.querySelector('.rail-new-menu [role="menuitem"]')?.getAttribute('aria-keyshortcuts'),
  }));
  await page.keyboard.press('Escape');
  check(`${name}-hints`, hints.toggle === 'Meta+B' && hints.create === 'Meta+N', hints);
  const scroll = await overflow(page);
  check(`${name}-page`, scroll <= 0 && !errors.length, { overflow: scroll, errors });
  await context.close();
}

for (const [name, scheme] of [['phone', 'light'], ['phone-dark', 'dark']]) {
  const { context, page, errors } = await open({ width: 375, height: 812 }, scheme);
  await page.keyboard.press('Meta+B');
  const opened = await drawerOpen(page);
  // The drawer slides in; the picture waits for it to settle.
  await page.waitForTimeout(SETTLE_MS);
  await page.screenshot({ path: `${out}/shortcuts-drawer-${name}.png` });
  await page.keyboard.press('Meta+B');
  const keptAfterB = await drawerOpen(page);
  await page.keyboard.press('Meta+K');
  const modalKeys = await page.evaluate(() => ({
    open: Boolean(document.querySelector('nav.sidebar.open')),
    focusedInside: Boolean(document.activeElement?.closest('[aria-modal="true"][aria-label="Bot 列表"]')),
    searchFocused: document.activeElement?.classList.contains('rail-search') ?? false,
  }));
  check(`${name}-modal-shortcuts`, keptAfterB && modalKeys.open && modalKeys.focusedInside && !modalKeys.searchFocused,
    { keptAfterB, ...modalKeys });
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Bot 列表', exact: true }).waitFor({ state: 'detached' });
  const closed = !(await drawerOpen(page));
  await page.keyboard.press('Meta+K');
  await page.waitForFunction(() => document.activeElement?.classList.contains('rail-search'));
  const searchInDrawer = await drawerOpen(page);
  await page.waitForTimeout(SETTLE_MS);
  await page.screenshot({ path: `${out}/shortcuts-search-${name}.png` });
  const scroll = await overflow(page);
  check(`${name}-drawer`, opened && closed && searchInDrawer && scroll <= 0 && !errors.length,
    { opened, closed, searchInDrawer, overflow: scroll, errors });
  await context.close();
}

await browser.close();
writeFileSync(`${out}/shortcuts-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
