// Exercise taps and a reduced visual area in Chromium. No account, native software keyboard or hardware phone.
import assert from 'node:assert/strict';
import { button, capture, checkFirstScreen, row, runBrowser } from './market-browser.mjs';

async function firstTask(page, label) {
  const viewport = page.viewportSize();
  assert(await page.evaluate(() => matchMedia('(pointer: coarse)').matches));
  const writes = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && /\/(messages|connectors)(\/|$)/.test(path)) writes.push(path);
  });
  const input = page.locator('#chat-composer');
  const close = async () => {
    await button(page, '关闭设置').tap();
    await page.locator('.settings-close').waitFor({ state: 'hidden' });
  };
  await checkFirstScreen(page);
  await button(page.locator('.work-examples'), '研发周报').tap();
  await page.locator('.work-sample-output').getByText(/搜索改版已合并/).waitFor();
  await capture(page, label + '-welcome');
  await button(page, '用我的材料').tap();
  await page.waitForFunction(() => {
    const box = document.querySelector('#chat-composer');
    return box === document.activeElement && box.value.slice(box.selectionStart, box.selectionEnd).startsWith('【');
  });
  await page.setViewportSize({ ...viewport, height: 390 });
  await page.keyboard.insertText('我的项目，周四验收。');
  const mine = await input.inputValue();
  assert(mine.includes('我的项目') && !mine.includes('【'));
  await capture(page, label + '-editing');
  await page.setViewportSize(viewport);
  await button(page, '选应用资料').tap();
  await row(page, 'gitee').getByRole('button', { name: '连接', exact: true }).tap();
  const form = row(page, 'gitee').locator('form');
  await form.waitFor();
  assert(!await form.evaluate(node => node.querySelector('input') === document.activeElement), 'No forced keyboard on touch');
  await capture(page, label + '-connect');
  await button(form, '取消').tap();
  await close();
  assert.equal(await input.inputValue(), mine);
  await button(page, '更多插件').tap();
  await button(page.locator('.market-filters'), /技能模板/).tap();
  await page.locator('[data-template="研发周报"] summary').tap();
  await capture(page, label + '-skills');
  await close();
  assert.equal(await input.inputValue(), mine);
  await button(page, '发送消息').tap();
  await page.waitForURL('**/#settings/models');
  await close();
  await page.reload();
  await page.waitForFunction(text => document.querySelector('#chat-composer')?.value === text, mine);
  assert.deepEqual(writes, []);
}

await runBrowser([
  ['small', 320, 568, 'light', firstTask],
  ['phone', 375, 667, 'dark', firstTask],
], { touch: true });
