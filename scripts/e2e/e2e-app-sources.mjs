import assert from 'node:assert/strict';
import { api, button, capture, closeSettings, row, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const endpoint = `/api/bots/${main.botId}`;
const selected = page => page.evaluate(id => JSON.parse(localStorage.getItem(`dailybot.draftApp.${id}`)), main.botId);
const waitHidden = locator => locator.waitFor({ state: 'hidden' });
const option = (page, name) => page.getByRole('option', { name });

async function onboard(page) {
  const text = '只看本周进展 @码云';
  const composer = page.locator('#chat-composer');
  const gitee = row(page, 'gitee');
  await composer.fill(text);
  await option(page, /Gitee/).waitFor();
  await capture(page, 'source-first-open');
  await page.keyboard.press('Enter');
  await gitee.locator('.connector-form').waitFor();
  await closeSettings(page);
  assert.equal(await composer.inputValue(), text);
  assert.equal(await selected(page), null);
  await composer.fill('');
  await composer.fill(text);
  await option(page, /Gitee/).click();
  await gitee.locator('input[type=password]').fill('test-market-access');
  await button(gitee, '验证并连接').click();
  await button(gitee, '选择资料').click();
  await gitee.locator('.connector-picker-paste input').fill('acme/widgets');
  await button(gitee, '加入列表').click();
  await gitee.locator('.connector-picker label:has(input:checked)', { hasText: 'acme/widgets' }).waitFor();
  await button(gitee, '保存').click();
  await button(gitee, '附到草稿').click();
  await page.locator('.app-source-chip', { hasText: 'acme/widgets' }).waitFor();
  assert.equal(await composer.inputValue(), '只看本周进展 ');
  assert.deepEqual(await selected(page), { connectorId: 'gitee', resource: 'acme/widgets', revision: 1 });
  await api(`${endpoint}/connectors/gitee`, 'PUT', {
    resources: ['acme/docs', 'acme/widgets'], expected: ['acme/widgets'], expectedConnectionRevision: 1,
  });
}

async function keyboard(page) {
  const composer = page.locator('#chat-composer');
  const menu = page.locator('.composer-sources');
  let reads = 0;
  page.on('request', r => { if (r.url().endsWith(`${endpoint}/connectors`)) reads++; });
  const initial = await api('/__e2e/state');
  await composer.fill('联系 user@example.org');
  assert(!await menu.count());
  await composer.fill('进度：＠');
  await option(page, /acme\/docs/).waitFor();
  await page.keyboard.insertText('ＧＩＴＥＥ');
  await option(page, /acme\/widgets/).waitFor();
  assert.equal(await page.getByRole('option').count(), 2);
  assert.equal(reads, 1);
  assert.deepEqual((await api('/__e2e/state')).gitee, initial.gitee);
  assert.equal(await selected(page), null);
  await page.keyboard.press('ArrowDown');
  await capture(page, 'source-keyboard');
  assert.equal(await option(page, /acme\/widgets/).getAttribute('aria-selected'), 'true');
  assert.equal(await composer.getAttribute('aria-activedescendant'), await option(page, /acme\/widgets/).getAttribute('id'));
  await composer.press('Control+Enter');
  await menu.waitFor();
  assert.equal((await api(`${endpoint}/chat`)).tasks.length, 0);
  for (const key of ['Enter', 'Escape']) {
    await composer.evaluate((node, key) => node.dispatchEvent(new KeyboardEvent('keydown', {
      bubbles: true, cancelable: true, key, isComposing: true,
    })), key);
    assert(await menu.isVisible());
  }
  await page.keyboard.press('Enter');
  await waitHidden(menu);
  assert.equal(await composer.inputValue(), '进度：');
  assert.equal((await selected(page)).resource, 'acme/widgets');
  assert.equal((await api(`${endpoint}/chat`)).tasks.length, 0);
  await page.keyboard.insertText('查看导出问题');
  assert.equal(await composer.inputValue(), '进度：查看导出问题');
  await page.reload();
  await page.locator('.app-source-chip', { hasText: 'acme/widgets' }).waitFor();
  assert.equal(await composer.inputValue(), '进度：查看导出问题');
  await api('/__e2e/next/gitee', 'POST', {});
  await composer.press('Enter');
  await page.locator('.message-body', { hasText: '批量导出进度' }).waitFor();
  assert.equal((await api(`${endpoint}/chat`)).tasks.length, 1);
  assert.equal(await selected(page), null);
  assert.equal((await api('/__e2e/state')).models.length, 1);
}

async function touch(page) {
  const composer = page.locator('#chat-composer');
  await composer.fill('保留正文');
  await page.locator('.composer-plus').click();
  await page.getByRole('menuitem', { name: /引用应用资料/ }).click();
  const search = page.getByLabel('搜索应用资料');
  await search.waitFor();
  assert(await search.evaluate(node => document.activeElement === node));
  await search.fill('Ｇｉｔｅｅ docs');
  await option(page, /acme\/docs/).waitFor();
  await capture(page, 'phone-source-picker');
  await page.keyboard.press('Escape');
  await waitHidden(search);
  assert(await page.locator('.composer-plus').evaluate(node => document.activeElement === node));
  await page.locator('.composer-plus').click();
  await page.getByRole('menuitem', { name: /引用应用资料/ }).click();
  await option(page, /acme\/docs/).click();
  assert.equal((await selected(page)).resource, 'acme/docs');
  await button(page, '更换').click();
  await option(page, /acme\/widgets/).click();
  await page.locator('.app-source-chip', { hasText: 'acme/widgets' }).waitFor();
  assert.equal(await composer.inputValue(), '保留正文');
  await capture(page, 'phone-source-chip');
  await button(page, '恢复常规权限').click();
  assert.equal(await selected(page), null);
  await composer.fill('读 @gitee');
  await option(page, /acme\/docs/).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await composer.inputValue(), '读 @gitee');
  assert.equal(await selected(page), null);
  await composer.fill('读 @widgets');
  await option(page, /acme\/widgets/).waitFor();
  await page.keyboard.press('Tab');
  await page.locator('.app-source-chip', { hasText: 'acme/widgets' }).waitFor();
  assert.equal(await composer.inputValue(), '读 ');
}

async function interrupted(page) {
  const composer = page.locator('#chat-composer');
  const { otherId } = await api('/__e2e/state');
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(`**${endpoint}/connectors`, async route => {
    held.resolve();
    await release.promise;
    await route.continue();
  });
  try {
    await composer.fill('@gitee');
    await held.promise;
    await composer.press('Enter');
    assert.equal(await composer.inputValue(), '@gitee');
    assert(await button(page, '发送消息').isDisabled());
    await page.locator(`.bot-item[data-bot-id="${otherId}"]`).click();
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
  await page.waitForFunction(id => localStorage.getItem('dailybot.selected') === id, otherId);
  assert.equal(await composer.inputValue(), '');
  assert.equal(await selected(page), null);
  assert.equal((await api(`${endpoint}/chat`)).tasks.length, 1);
  assert.equal((await api(`/api/bots/${otherId}/chat`)).tasks.length, 0);
  await composer.fill('@码云');
  await option(page, /Gitee/).waitFor();
  assert(!await page.getByText('acme/widgets').count());
}

await runBrowser([
  ['first', 1280, 800, 'light', onboard],
  ['keyboard', 1440, 900, 'dark', keyboard],
  ['phone', 375, 812, 'light', touch],
  ['switch', 1280, 720, 'light', interrupted],
]);
