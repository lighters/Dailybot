import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// The rail avatar's right-click menu (after Grok Bot's): right-click, Shift+F10 and a long press on touch open it,
// Escape gives the keyboard back, and pin, hide and archive (asked in the page) change the rail. Changes data, so it
// runs last on its host. Usage: node e2e-avatar-menu.mjs <seed JSON> <out dir>; exits 1 when a rule fails.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const check = (rule, ok, detail) => {
  results[rule] = detail;
  if (!ok) failures.push(rule);
};

async function open(viewport, extra = {}) {
  const context = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1, ...extra });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.addInitScript(main => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', main);
  }, seed.main);
  await page.goto(base);
  await page.waitForSelector('.bot-item', { state: 'attached' });
  return { page, errors };
}
const bot = (page, botId) => page.locator(`.bot-item[data-bot-id="${botId}"]`);
const items = page => page.locator('.rail-menu [role="menuitem"]').allTextContents();
const railIds = page => page.locator('.bot-item').evaluateAll(nodes => nodes.map(node => node.dataset.botId));
const focusedBot = page => page.evaluate(() => document.activeElement?.getAttribute('data-bot-id'));
const inside = page => page.locator('.rail-menu').evaluate(menu => {
  const box = menu.getBoundingClientRect();
  return box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
});

for (const [name, viewport] of [['desktop', { width: 1280, height: 720 }], ['wide', { width: 1920, height: 1000 }]]) {
  const { page, errors } = await open(viewport);
  await bot(page, seed.meeting).click({ button: 'right' });
  await page.waitForSelector('.rail-menu');
  check(`${name}-items`, (await items(page)).join('|') === '置顶|复制链接|从列表隐藏|归档', await items(page));
  check(`${name}-inside`, await inside(page), true);
  check(`${name}-focus`, await page.evaluate(() => document.activeElement?.getAttribute('role')) === 'menuitem', 'menuitem');
  const menus = await page.locator('[role="menu"]:visible').count();
  check(`${name}-one-menu`, menus === 1, menus);
  await page.screenshot({ path: `${out}/avatar-menu-${name}.png` });
  await page.keyboard.press('Escape');
  await page.waitForSelector('.rail-menu', { state: 'detached' });
  check(`${name}-escape`, await focusedBot(page) === seed.meeting, await focusedBot(page));
  check(`${name}-errors`, errors.length === 0, errors);
  await page.context().close();
}

const { page, errors } = await open({ width: 1280, height: 720 });
// Keyboard: Shift+F10 on the focused avatar, arrows move through the items.
await bot(page, seed.research).focus();
await page.keyboard.press('Shift+F10');
await page.waitForSelector('.rail-menu');
await page.keyboard.press('ArrowDown');
const second = await page.evaluate(() => document.activeElement?.textContent);
check('keyboard-arrow', second === '复制链接', second);
await page.keyboard.press('Escape');
// The main assistant offers only the link, which copies the #open/ address of this host.
await bot(page, seed.main).click({ button: 'right' });
check('main-items', (await items(page)).join('|') === '复制链接', await items(page));
await page.locator('.rail-menu [role="menuitem"]').first().click();
await page.locator('.rail-menu', { hasText: '已复制链接' }).waitFor({ timeout: 2000 }).catch(() => {});
const copied = await page.locator('.rail-menu').textContent();
const clipboard = await page.evaluate(() => navigator.clipboard.readText());
check('copy-link', copied === '已复制链接' && clipboard === `${base}/#open/${seed.main}`, { copied, clipboard });
await page.waitForSelector('.rail-menu', { state: 'detached' });
// Pin moves the assistant up to just under the main one.
const before = await railIds(page);
await bot(page, before.at(-1)).click({ button: 'right' });
await page.locator('.rail-menu [role="menuitem"]', { hasText: '置顶' }).click();
await page.waitForFunction(id => document.querySelectorAll('.bot-item')[1]?.dataset.botId === id, before.at(-1));
check('pin', (await railIds(page))[1] === before.at(-1), await railIds(page));
await bot(page, before.at(-1)).click({ button: 'right' });
check('unpin-offered', (await items(page))[0] === '取消置顶', await items(page));
await page.keyboard.press('Escape');
// Focus that already left the rail is not pulled back into it when an avatar it once sat on goes away later
// (hidden from another device): the page keeps the focus where the reader left it.
const patchHidden = async hidden => {
  const listed = (await (await fetch(`${base}/api/bots`)).json()).bots.find(entry => entry.botId === seed.research);
  await fetch(`${base}/api/bots/${seed.research}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedProfileVersion: listed.profileVersion, patch: { hidden } }),
  });
};
await bot(page, seed.research).focus();
await page.locator('#chat-composer').focus();
await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
await patchHidden(true);
await bot(page, seed.research).waitFor({ state: 'detached' });
await page.waitForTimeout(300);
const leftAlone = await page.evaluate(() => document.activeElement === document.body);
check('focus-left-rail-stays', leftAlone, await page.evaluate(() => document.activeElement?.getAttribute('aria-label')));
await patchHidden(false);
await bot(page, seed.research).waitFor();
// The same when focus left the rail for nothing: a click on a blank part of the rail puts it on the page body.
await bot(page, seed.research).focus();
await page.mouse.click(10, 10);
const clickedToBody = await page.evaluate(() => document.activeElement === document.body);
await patchHidden(true);
await bot(page, seed.research).waitFor({ state: 'detached' });
await page.waitForTimeout(300);
const leftAloneAfterClick = await page.evaluate(() => document.activeElement === document.body);
check('focus-clicked-away-stays', clickedToBody && leftAloneAfterClick, { clickedToBody, leftAloneAfterClick });
await patchHidden(false);
await bot(page, seed.research).waitFor();
// Hide takes the open chat with it; the main assistant's chat takes its place.
await bot(page, seed.research).click();
await bot(page, seed.research).click({ button: 'right' });
await page.locator('.rail-menu [role="menuitem"]', { hasText: '从列表隐藏' }).click();
await bot(page, seed.research).waitFor({ state: 'detached' });
const heading = await page.locator('.bot-heading strong').textContent();
check('hide', !(await railIds(page)).includes(seed.research) && heading?.includes('Daily'), heading);
// The hidden avatar was where focus would return; it goes to the assistant now open in the rail instead.
await page.waitForTimeout(300);
const afterHide = await page.evaluate(() => document.activeElement?.getAttribute('aria-current') === 'page');
check('hide-focus', afterHide, await page.evaluate(() => document.activeElement?.tagName));
// Archive asks in the page first; cancelling leaves the assistant where it was.
await bot(page, seed.meeting).click({ button: 'right' });
await page.locator('.rail-menu .rail-menu-danger').click();
await page.waitForSelector('[role="alertdialog"]');
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/avatar-menu-archive-dialog.png` });
const dialogText = await page.locator('[role="alertdialog"] h2').textContent();
await page.locator('[role="alertdialog"] button', { hasText: '取消' }).click();
check('archive-cancel', (await railIds(page)).includes(seed.meeting) && dialogText === '归档“会议助手”？', dialogText);
await bot(page, seed.meeting).click({ button: 'right' });
await page.locator('.rail-menu .rail-menu-danger').click();
await page.getByRole('alertdialog').getByRole('button', { name: '归档', exact: true }).click();
await bot(page, seed.meeting).waitFor({ state: 'detached' });
check('archive', !(await railIds(page)).includes(seed.meeting), await railIds(page));
await page.waitForTimeout(300);
const afterArchive = await page.evaluate(() => document.activeElement?.getAttribute('aria-current') === 'page');
check('archive-focus', afterArchive, await page.evaluate(() => document.activeElement?.tagName));
// 编辑助手 holds the same actions under the same names, and its 归档 asks first as well.
await bot(page, seed.created).click();
await page.locator('.bot-heading').click();
await page.locator('[aria-label="编辑助手"]').click();
const profileActions = await page.locator('.profile-actions button').allTextContents();
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/avatar-menu-profile.png` });
await page.locator('.profile-actions button', { hasText: /^归档$/u }).click({ timeout: 3000 }).catch(() => {});
const modalAsks = await page.locator('[role="alertdialog"]').isVisible().catch(() => false);
const sameNames = /^复制助手\|(取消)?置顶\|从列表隐藏\|归档$/u.test(profileActions.join('|'));
check('profile-same-actions', sameNames && modalAsks, { profileActions, modalAsks });
if (modalAsks) await page.locator('[role="alertdialog"] button', { hasText: '取消' }).click();
// A failed pin from 编辑助手 is told inside it, not on the banner its backdrop covers.
const PIN_FAILURE = '合成失败：置顶没有改变';
await page.route(`**/api/bots/${seed.created}`, route => route.request().method() === 'PATCH'
  ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: PIN_FAILURE }) })
  : route.continue());
await page.locator('.profile-actions button', { hasText: /^(取消)?置顶$/u }).click();
const profileError = page.locator('[aria-labelledby="profile-title"] [role="alert"]', { hasText: PIN_FAILURE });
const shownInProfile = await profileError.waitFor({ timeout: 3000 }).then(() => true, () => false);
const bannerOutside = await page.locator(`text=${PIN_FAILURE}`).count();
await page.screenshot({ path: `${out}/avatar-menu-profile-error.png` });
check('profile-error-inside', shownInProfile && bannerOutside === 1, { shownInProfile, bannerOutside });
await page.unroute(`**/api/bots/${seed.created}`);
await page.keyboard.press('Escape');
check('desktop-actions-errors', errors.length === 0, errors);
await page.context().close();

// Phone: a long press in the drawer opens the menu over it; Escape closes the menu and leaves the drawer open.
const phone = await open({ width: 375, height: 812 }, { hasTouch: true, isMobile: true });
await phone.page.click('.mobile-menu');
await phone.page.waitForSelector('.sidebar.open');
await phone.page.waitForTimeout(400);
const target = await bot(phone.page, seed.main).boundingBox();
const at = { x: target.x + 30, y: target.y + target.height / 2 };
await bot(phone.page, seed.main).dispatchEvent('pointerdown', { pointerType: 'touch', clientX: at.x, clientY: at.y, isPrimary: true });
await phone.page.waitForSelector('.rail-menu', { timeout: 2000 });
await bot(phone.page, seed.main).dispatchEvent('pointerup', { pointerType: 'touch', clientX: at.x, clientY: at.y, isPrimary: true });
check('phone-long-press', await phone.page.locator('.rail-menu').isVisible(), await items(phone.page));
check('phone-inside', await inside(phone.page), true);
await phone.page.screenshot({ path: `${out}/avatar-menu-phone.png` });
await phone.page.keyboard.press('Escape');
await phone.page.waitForSelector('.rail-menu', { state: 'detached' });
check('phone-drawer-stays', await phone.page.locator('.sidebar.open').count() === 1, true);
// Escape in the archive dialog closes only the dialog: the drawer behind it stays open.
await bot(phone.page, seed.created).click({ button: 'right' });
await phone.page.locator('.rail-menu .rail-menu-danger').click();
await phone.page.waitForSelector('[role="alertdialog"]');
await phone.page.keyboard.press('Escape');
await phone.page.waitForSelector('[role="alertdialog"]', { state: 'detached' });
await phone.page.waitForTimeout(300);
check('phone-dialog-escape-keeps-drawer', await phone.page.locator('.sidebar.open').count() === 1, true);
// Archived from 编辑助手 with the drawer closed: the button that opened the confirmation is gone, and focus lands on
// the composer on screen, not on the rail item hidden off screen.
await bot(phone.page, seed.created).click();
await phone.page.waitForSelector('.sidebar.open', { state: 'detached' });
await phone.page.click('.bot-heading');
await phone.page.locator('[aria-label="编辑助手"]').click();
await phone.page.locator('.profile-actions button', { hasText: /^归档$/u }).click();
await phone.page.getByRole('alertdialog').getByRole('button', { name: '归档', exact: true }).click();
await phone.page.waitForSelector('[aria-modal="true"]', { state: 'detached' });
await phone.page.waitForTimeout(400);
// On a touch screen the landing is the conversation, not the composer: focusing a text field would pop the keyboard.
const phoneFocus = await phone.page.evaluate(() => ({
  coarse: matchMedia('(pointer: coarse)').matches,
  target: document.activeElement?.id || document.activeElement?.className,
}));
check('phone-archive-focus-not-editable', phoneFocus.coarse && phoneFocus.target === 'conversation', phoneFocus);
check('phone-errors', phone.errors.length === 0, phone.errors);

await browser.close();
writeFileSync(`${out}/avatar-menu-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
