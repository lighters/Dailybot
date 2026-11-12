import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// A modal dialog keeps the keyboard: Tab never reaches the rail or the composer behind it, and closing it gives the
// page back. Checks the create dialog, settings and the assistant editor at desktop and phone width.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
for (const [name, width, height] of [['desktop', 1280, 720], ['phone', 375, 812]]) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  await page.addInitScript(main => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', main);
  }, seed.main);
  // The third entry is the control that opened the dialog, where focus goes back on close (none for a hash link).
  const dialogs = [
    ['create', async () => {
      if (name === 'phone') await page.click('.mobile-menu');
      await page.click('.rail-new');
      await page.click('.rail-new-menu [role="menuitem"]:has-text("新建助手")');
    }, '新建'],
    ['settings', async () => page.goto(`${base}/#settings/general`), undefined],
    ['settings-shortcut', async () => {
      await page.locator('#chat-composer').focus();
      await page.keyboard.press('Meta+,');
    }, 'opener-composer'],
    ['profile', async () => {
      await page.click('.bot-heading');
      await page.click('[aria-label^="编辑"]');
    }, 'opener-edit'],
    // Opened from a menu item that goes away with the menu: focus returns to the menu's button, and Escape leaves
    // the assistant panel behind the dialog open.
    ['settings-from-menu', async () => {
      if (name !== 'phone') await page.click('.bot-heading');
      if (name === 'phone') await page.click('.mobile-menu');
      await page.click('[aria-label^="账户与设置"]');
      await page.click('.account-menu [role="menuitem"]:has-text("设置")');
    }, 'opener-account'],
  ];
  for (const [dialog, open, opener] of dialogs) {
    await page.goto(base);
    await page.waitForSelector('.bot-item', { state: 'attached' });
    await open();
    await page.waitForSelector('[aria-modal=true]');
    await page.waitForTimeout(100);
    if (dialog.startsWith('settings')) {
      const initial = await page.evaluate(() => document.activeElement?.id);
      if (initial !== 'settings-section-title') failures.push(`${dialog}-${name}-initial-heading`);
      if (name === 'phone') {
        await page.getByRole('button', { name: '返回设置目录', exact: true }).click();
        const directoryFocus = await page.getByRole('textbox', { name: '搜索设置' }).evaluate(n => document.activeElement === n);
        if (!directoryFocus) failures.push(`${dialog}-${name}-directory-focus`);
      }
      await page.locator('.settings-nav').getByRole('button', { name: '消息渠道', exact: true }).click();
      await page.waitForFunction(() => {
        const title = document.getElementById('settings-section-title');
        return title?.textContent === '消息渠道' && document.activeElement === title;
      });
      const sectionFocus = await page.locator('#settings-section-title').evaluate(n => document.activeElement === n);
      if (!sectionFocus) failures.push(`${dialog}-${name}-section-focus`);
    }
    // Opening moves focus into the dialog, whatever opened it (settings also opens from a link).
    const focusedInside = await page.evaluate(() => Boolean(document.activeElement?.closest('[aria-modal=true]')));
    // Escape that ends an input method's composition belongs to the input method, not the dialog.
    await page.evaluate(() => {
      const target = document.activeElement ?? document.body;
      const composing = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true });
      target.dispatchEvent(composing);
      const ime = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      Object.defineProperty(ime, 'keyCode', { get: () => 229 });
      target.dispatchEvent(ime);
    });
    const keptWhileComposing = await page.locator('[aria-modal=true]').count() === 1;
    const escaped = new Set();
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press('Tab');
      // Past the dialog's last control focus leaves for the browser itself (the body), as with a native <dialog>; only a
      // control on the page behind counts as escaping.
      const inside = await page.evaluate(() => document.activeElement === document.body
        || Boolean(document.activeElement?.closest('[aria-modal=true]')));
      if (inside) continue;
      escaped.add(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName));
    }
    // Escape belongs to the dialog; put focus back first so a dialog that let focus out still closes here.
    await page.evaluate(() => document.querySelector('[aria-modal=true] button')?.focus());
    await page.keyboard.press('Escape');
    await page.waitForSelector('[aria-modal=true]', { state: 'detached' });
    const restored = await page.evaluate(() => document.querySelectorAll('[inert]').length === 0);
    const focus = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName);
    const phoneDrawer = name === 'phone' && (dialog === 'create' || dialog === 'settings-from-menu');
    const returned = phoneDrawer ? focus === '打开 Bot 列表' : opener === undefined
      || (opener === 'opener-composer' ? await page.evaluate(() => document.activeElement?.id === 'chat-composer')
        : opener === 'opener-edit' ? focus?.startsWith('编辑')
          : opener === 'opener-account' ? focus?.startsWith('账户与设置') : focus === opener);
    const panelKept = dialog !== 'settings-from-menu' || name === 'phone' || await page.locator('[aria-label="编辑助手"]').count() === 1;
    results[`${dialog}-${name}`] = { escaped: [...escaped], restored, focus, panelKept, focusedInside, keptWhileComposing };
    if (escaped.size || !restored || !returned || !panelKept || !focusedInside || !keptWhileComposing) {
      failures.push(`${dialog}-${name}`);
    }
  }
}
await browser.close();
writeFileSync(`${out}/dialog-focus-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
