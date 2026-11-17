import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = resolve(process.argv[2]);
const base = process.env.DAILYBOT_E2E_BASE;
if (!base) throw new Error('An isolated host URL is required');
await mkdir(out, { recursive: true });
const report = { synthetic: true, realModels: false, errors: [], screenshots: [], checks: [] };
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
const page = await context.newPage();
page.on('pageerror', error => report.errors.push(error.message));
const mode = name => page.getByRole('radio', { name, exact: true });
const action = name => page.getByRole('button', { name, exact: true });
const preferences = () => page.evaluate(() => JSON.parse(localStorage.getItem('dailybot.appearance') || 'null'));
async function paletteIs(id) {
  await page.waitForFunction(id => document.documentElement.dataset.palette === id, id);
}
async function openAppearance() {
  await page.goto(`${base}/#settings/appearance`);
  await page.getByRole('heading', { name: '外观', exact: true }).waitFor();
}
try {
  await context.addInitScript(() => {
    if (!localStorage.getItem('dailybot.theme')) localStorage.setItem('dailybot.theme', 'dark');
  });
  await openAppearance();
  assert.equal(await mode('深色').getAttribute('aria-checked'), 'true');
  await mode('浅色').click();
  await action('浅深都使用森林').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  assert(await action('浅深都使用森林').evaluate(node => node === document.activeElement));
  await page.screenshot({ path: join(out, 'appearance-card-focus-1280.png') });
  report.screenshots.push('appearance-card-focus-1280.png');
  await page.keyboard.press('Enter');
  assert.equal((await preferences()).light, 'grove', 'keyboard activation still selects both modes');
  assert.equal((await preferences()).dark, 'grove');
  await action('浅深都使用海洋').focus();
  await page.keyboard.press('Space');
  assert.equal((await preferences()).light, 'ocean');
  assert.equal((await preferences()).dark, 'ocean');
  await action('浅深都使用森林').click();
  const oceanCard = page.locator('.appearance-theme-card').filter({ has: action('浅深都使用海洋') });
  await oceanCard.click({ position: { x: 12, y: 12 } });
  assert.equal((await preferences())?.light, 'ocean', 'the card padding selects the theme');
  assert.equal((await preferences())?.dark, 'ocean');
  await action('浅色使用森林').click();
  await paletteIs('grove');
  await action('深色使用海洋').click();
  await paletteIs('grove');
  await mode('深色').click();
  await paletteIs('ocean');
  await mode('跟随系统').click();
  await page.emulateMedia({ colorScheme: 'light' });
  await paletteIs('grove');
  await page.emulateMedia({ colorScheme: 'dark' });
  await paletteIs('ocean');
  await mode('浅色').click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await paletteIs('grove');
  await page.reload();
  await page.getByRole('heading', { name: '外观', exact: true }).waitFor();
  assert.equal(await action('浅色使用森林').getAttribute('aria-pressed'), 'true');
  assert.equal(await action('深色使用海洋').getAttribute('aria-pressed'), 'true');
  await paletteIs('grove');
  const beforeExport = await preferences();
  const presetDownload = page.waitForEvent('download');
  await action('导出玫瑰').click();
  await presetDownload;
  assert.deepEqual(await preferences(), beforeExport, 'export must not activate its card');
  report.checks.push('whole-card click, independent child controls, system changes, pinned mode and reload');

  const other = await context.newPage();
  await other.goto(`${base}/#settings/appearance`);
  await other.getByRole('heading', { name: '外观', exact: true }).waitFor();
  await mode('深色').click();
  await other.waitForFunction(() => document.documentElement.dataset.palette === 'ocean');
  await mode('浅色').click();
  await other.waitForFunction(() => document.documentElement.dataset.palette === 'grove');
  await other.close();
  report.checks.push('cross-tab preference synchronization');

  const before = await preferences();
  await action('创建主题').click();
  await page.getByRole('heading', { name: '创建主题', exact: true }).waitFor();
  await page.getByLabel('主题名称', { exact: true }).fill('取消预览');
  await page.getByLabel('浅色强调色', { exact: true }).fill('#336699');
  await page.waitForFunction(() => document.documentElement.dataset.palette.startsWith('custom-'));
  const pinnedPreview = await page.evaluate(() => document.documentElement.dataset.palette);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await paletteIs(pinnedPreview);
  assert.deepEqual(await preferences(), before);
  await action('取消').click();
  await paletteIs('grove');
  assert(await action('创建主题').evaluate(node => node === document.activeElement));
  assert.deepEqual(await preferences(), before);
  await mode('跟随系统').click();
  await action('创建主题').click();
  await page.waitForFunction(() => document.documentElement.dataset.palette.startsWith('custom-'));
  const systemPreview = await page.evaluate(() => document.documentElement.dataset.palette);
  const lightPreviewBg = await page.evaluate(() => document.documentElement.style.getPropertyValue('--bg'));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(color => document.documentElement.style.getPropertyValue('--bg') !== color, lightPreviewBg);
  await paletteIs(systemPreview);
  await action('取消').click();
  await paletteIs('ocean');
  await mode('浅色').click();
  await paletteIs('grove');
  report.checks.push('draft preview survives media changes in pinned and system mode; cancel restores palette and focus');

  await action('创建主题').click();
  await page.getByLabel('主题名称', { exact: true }).fill('验收主题');
  await page.getByLabel('浅色背景色', { exact: true }).fill('#fffdf9');
  await page.getByLabel('浅色强调色', { exact: true }).fill('#a13c24');
  await page.getByLabel('深色背景色', { exact: true }).fill('#221916');
  await page.getByLabel('深色强调色', { exact: true }).fill('#edae7d');
  await action('保存并应用').click();
  await action('浅色使用验收主题').waitFor();
  const saved = await preferences();
  assert.equal(saved.custom.length, 1);
  assert.equal(saved.light, saved.dark);
  await paletteIs(saved.light);
  await page.reload();
  await action('浅色使用验收主题').waitFor();
  await paletteIs(saved.light);
  const downloadEvent = page.waitForEvent('download');
  await action('导出验收主题').click();
  const download = await downloadEvent;
  const json = await readFile(await download.path(), 'utf8');
  const exported = JSON.parse(json);
  assert.deepEqual(Object.keys(exported).sort(), ['dark', 'light', 'name', 'version']);
  assert.equal(exported.name, '验收主题');
  report.checks.push('custom creation, activation, reload and actual JSON download');

  await action('编辑验收主题').click();
  await page.getByLabel('浅色强调色', { exact: true }).fill('#oops');
  await action('保存并应用').click();
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await preferences(), saved);
  await action('取消').click();
  await paletteIs(saved.light);
  await action('导入主题').click();
  await page.getByLabel('主题 JSON', { exact: true }).fill('invalid json');
  await action('导入并应用').click();
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await preferences(), saved);
  const importedJson = JSON.stringify({ ...exported, name: '导入验收' });
  const fileChooserEvent = page.waitForEvent('filechooser');
  await action('选择主题文件').click();
  const fileChooser = await fileChooserEvent;
  await fileChooser.setFiles({ name: 'dailybot-theme.json', mimeType: 'application/json', buffer: Buffer.from(importedJson) });
  await page.waitForFunction(value => document.querySelector('.appearance-editor textarea')?.value === value, importedJson);
  await action('导入并应用').click();
  await action('浅色使用导入验收').waitFor();
  const imported = await preferences();
  assert.equal(imported.custom.length, 2);
  assert.notEqual(imported.light, saved.light);
  await paletteIs(imported.light);
  await action('删除导入验收').click();
  await action('保留主题').click();
  assert.deepEqual(await preferences(), imported);
  await action('删除导入验收').click();
  await action('确认删除导入验收').click();
  await paletteIs('dailybot');
  const removed = await preferences();
  assert.equal(removed.custom.length, 1);
  assert.equal(removed.light, 'dailybot');
  assert.equal(removed.dark, 'dailybot');
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent')), '');
  report.checks.push('invalid edit/import preserve saved state; import creates a new identity; deletion clears references');

  await action('导入主题').click();
  await page.getByLabel('主题 JSON', { exact: true }).fill(json);
  await page.evaluate(() => {
    window.originalThemeFileText = File.prototype.text;
    File.prototype.text = () => new Promise(resolve => { window.releaseThemeRead = resolve; });
  });
  const pendingChooserEvent = page.waitForEvent('filechooser');
  await action('选择主题文件').click();
  await (await pendingChooserEvent).setFiles({ name: 'slow.json', mimeType: 'application/json', buffer: Buffer.from(json) });
  await page.waitForFunction(() => window.releaseThemeRead);
  assert(await action('正在读取主题文件…').isDisabled());
  await page.locator('.appearance-editor').evaluate(form => { form.requestSubmit(); });
  await page.getByRole('alert').filter({ hasText: '正在读取主题文件' }).waitFor();
  assert.deepEqual(await preferences(), removed);
  const manualJson = JSON.stringify({ ...exported, name: '后续粘贴' });
  await page.getByLabel('主题 JSON', { exact: true }).fill(manualJson);
  await page.evaluate(value => { window.releaseThemeRead(value); File.prototype.text = window.originalThemeFileText; }, json);
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(await page.getByLabel('主题 JSON', { exact: true }).inputValue(), manualJson);
  await action('导入并应用').click();
  await action('浅色使用后续粘贴').waitFor();
  await action('删除后续粘贴').click();
  await action('确认删除后续粘贴').click();
  report.checks.push('pending file blocks old-content submission and late file results cannot replace newer pasted JSON');

  const beforeCap = await preferences();
  const capacityTab = await context.newPage();
  await capacityTab.goto(`${base}/`);
  const cappedCustom = Array.from({ length: 19 }, (_, index) => ({
    id: `custom-cap-${index}`, name: `容量 ${index}`, light: exported.light, dark: exported.dark,
  }));
  await capacityTab.evaluate(custom => localStorage.setItem('dailybot.appearance', JSON.stringify({
    version: 1, light: 'dailybot', dark: 'dailybot', custom,
  })), cappedCustom);
  await action('编辑容量 0').waitFor();
  await action('创建主题').click();
  await page.getByLabel('主题名称', { exact: true }).fill('第21个主题');
  await capacityTab.evaluate(custom => localStorage.setItem('dailybot.appearance', JSON.stringify({
    version: 1, light: 'dailybot', dark: 'dailybot', custom,
  })), [...cappedCustom, { ...cappedCustom[0], id: 'custom-cap-19', name: '容量 19' }]);
  await action('保存并应用').click();
  await page.getByRole('alert').filter({ hasText: '最多保存 20 个' }).waitFor();
  assert.equal((await preferences()).custom.length, 20);
  await action('取消').click();
  await action('编辑容量 0').click();
  await page.getByLabel('主题名称', { exact: true }).fill('容量内编辑');
  await action('保存并应用').click();
  await action('浅色使用容量内编辑').waitFor();
  assert.equal((await preferences()).custom.length, 20);
  await capacityTab.evaluate(value => localStorage.setItem('dailybot.appearance', JSON.stringify({ version: 1, ...value })), beforeCap);
  await action('编辑验收主题').waitFor();
  await capacityTab.close();
  report.checks.push('a cross-tab twentieth theme blocks a pending new save while editing an existing theme still works');

  await mode('浅色').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await mode('深色').getAttribute('aria-checked'), 'true');
  await action('浅色使用海洋').focus();
  await page.keyboard.press('Space');
  assert.equal(await action('浅色使用海洋').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Enter');
  assert.equal(await action('浅色使用海洋').getAttribute('aria-pressed'), 'true');
  report.checks.push('mode arrow navigation, palette Space/Enter and non-deselectable selection');

  for (const width of [1280, 1920, 375]) for (const scheme of ['浅色', '深色']) {
    await page.setViewportSize({ width, height: 900 });
    await mode(scheme).click();
    await action('浅深都使用森林').click();
    await oceanCard.click({ position: { x: 12, y: 12 } });
    await paletteIs('ocean');
    assert.equal((await preferences()).light, 'ocean');
    assert.equal((await preferences()).dark, 'ocean');
    await page.locator('.settings-pane').evaluate(node => { node.scrollTop = 0; });
    await page.evaluate(() => document.fonts.ready);
    const metrics = await page.locator('.settings-dialog').evaluate(node => ({
      overflow: node.scrollWidth > node.clientWidth + 1,
      documentOverflow: document.documentElement.scrollWidth > innerWidth,
    }));
    assert.equal(metrics.overflow, false, `${width} ${scheme}: dialog overflow`);
    assert.equal(metrics.documentOverflow, false);
    if (width >= 1280) {
      const description = await page.locator('.appearance-section-heading p').evaluate(node => ({
        height: node.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(getComputedStyle(node).lineHeight),
      }));
      assert(description.height <= description.lineHeight + 1, `${width}: the theme description should fit on one line`);
    }
    for (const control of await page.locator('.appearance-settings button').all()) {
      const box = await control.boundingBox();
      assert(box && box.width >= 44 && box.height >= 44, `Small appearance control: ${await control.textContent()}`);
    }
    const file = `appearance-${scheme === '浅色' ? 'light' : 'dark'}-${width}.png`;
    await page.screenshot({ path: join(out, file) });
    report.screenshots.push(file);
  }
  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [entry, state] of [['创建主题', 'editor'], ['导入主题', 'import']]) {
      await action(entry).click();
      await page.getByRole('heading', { name: entry, exact: true }).waitFor();
      const back = await action('返回外观').evaluate(button => {
        const bounds = button.getBoundingClientRect();
        const icon = button.querySelector('svg').getBoundingClientRect();
        const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
        let text = walker.nextNode();
        while (text && !text.textContent.trim()) text = walker.nextNode();
        const range = document.createRange();
        range.selectNodeContents(text);
        const label = range.getBoundingClientRect();
        return {
          left: icon.left - bounds.left,
          right: bounds.right - label.right,
          centerDifference: Math.abs((icon.top + icon.bottom - label.top - label.bottom) / 2),
        };
      });
      assert(back.left >= 8 && back.right >= 8, `${width}: return control needs space on both sides`);
      assert(Math.abs(back.left - back.right) <= 1, `${width}: return control horizontal padding must be balanced`);
      assert(back.centerDifference <= 2, `${width}: return icon and text must be vertically centered`);
      await page.locator('.settings-pane').evaluate(node => { node.scrollTop = 0; });
      const file = `appearance-${state}-${width}.png`;
      await page.screenshot({ path: join(out, file) });
      report.screenshots.push(file);
      assert.equal(await page.locator('.settings-dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1), false);
      await action('取消').click();
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  const persisted = await preferences();
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new Error('synthetic blocked storage'); };
  });
  await action('浅深都使用鸢尾').click();
  await paletteIs('iris');
  await page.getByRole('status').filter({ hasText: '本次已应用，但浏览器未能保存' }).waitFor();
  assert.deepEqual(await preferences(), persisted);
  report.checks.push('three widths, both modes, 44px controls, no overflow and explicit blocked-storage state');
  assert.deepEqual(report.errors, []);
} finally {
  await writeFile(join(out, 'appearance-e2e.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
console.log(JSON.stringify(report, null, 2));
