// No model and no provider account. A preview, a connector form or a skill install cannot send a chat message.
import assert from 'node:assert/strict';
import { api, button, capture, checkFirstScreen, closeSettings, market, row, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const skills = `/api/bots/${main.botId}/skills`;
const draftKey = `dailybot.draft.${main.botId}`;
const cases = [
  ['desktop', 1280, 720, 'light', '研发周报', 'gitee', '搜索改版已合并', '阻塞 · 导出功能待联调'],
  ['wide', 1920, 1080, 'dark', '群聊摘要', 'feishu', '小周提议周一评审', '周一是提议，未采用'],
  ['phone', 375, 812, 'light', '会议纪要', 'wecom', '培训由谁负责还没定', '待核 · 谁负责培训？'],
];

async function lostResponse(page, path, method) {
  let used = false;
  await page.route(`**${path}`, async route => {
    if (used || route.request().method() !== method) return route.fallback();
    used = true;
    const response = await route.fetch();
    assert(response.ok(), `${method} ${path}: HTTP ${response.status()}`);
    return route.abort('connectionreset');
  });
}

async function templates(page, initial) {
  const search = page.getByLabel('搜索应用或技能');
  await button(page.locator('.market-filters'), /技能模板/).click();
  await search.fill('码云');
  const card = page.locator('[data-template="研发周报"]');
  await card.locator('summary').click();
  assert.equal(await page.locator('[data-template]').count(), 1);
  assert.match(await card.locator('ol').innerText(), /来源/);
  await capture(page, 'preview-skill');
  await lostResponse(page, '/api/skills', 'POST');
  await button(card, '添加到技能库').click();
  const enable = button(card, `为 ${main.name} 启用`);
  await enable.waitFor();
  const listed = (await api('/api/skills')).skills;
  assert.equal(listed.length, 1);
  assert.deepEqual((await api(skills)).skillIds, []);
  await lostResponse(page, skills, 'PUT');
  await enable.click();
  await button(card, '选应用资料').click();
  await page.getByRole('heading', { name: '为「研发周报」选择一项资料' }).waitFor();
  assert.equal(await page.locator('[data-market-app]').count(), 2);
  await button(page, '返回技能').click();
  assert.equal(await search.inputValue(), '码云');
  await button(card, '追加到草稿').click();
  assert.deepEqual((await api(skills)).skillIds, [listed[0].skillId]);
  const text = await page.inputValue('#chat-composer');
  assert(text.startsWith(initial));
  assert.match(text.slice(initial.length), /「研发周报」/);
  assert.equal((await api('/api/skills')).skills.length, 1);
  await page.reload();
  await page.waitForFunction(value => document.querySelector('#chat-composer')?.value === value, text);
  await market(page);
  await button(page.locator('.market-filters'), /技能模板/).click();
  const other = page.locator('[data-template="会后行动清单"]');
  await button(other, '添加到技能库').click();
  const enableOther = button(other, `为 ${main.name} 启用`);
  await enableOther.waitFor();
  // A different window changes the template after the user has reviewed it.
  const changed = (await api('/api/skills')).skills.find(item => item.name === '会后行动清单');
  await api(`/api/skills/${changed.skillId}`, 'PATCH', {
    expectedRevision: changed.revision, name: changed.name, whenToUse: changed.whenToUse, body: '保留我自定义的核对清单',
  });
  const put = page.waitForResponse(r => r.url().endsWith(skills) && r.request().method() === 'PUT');
  await enableOther.click();
  assert.equal((await put).status(), 409);
  await other.getByText(/不同内容的同名技能/).waitFor();
  assert.deepEqual((await api(skills)).skillIds, [listed[0].skillId]);
  assert.equal((await api('/api/skills')).skills.find(item => item.skillId === changed.skillId).body, '保留我自定义的核对清单');
  await capture(page, 'edited-skill');
  await closeSettings(page);
}

async function slowMarket(page) {
  // Hold just the settings chunk until a keyboard user sees the loading dialog.
  const allow = Promise.withResolvers();
  await page.route(/\/assets\/SettingsDialog-[^/]+\.js$/, async route => {
    await allow.promise;
    await route.continue();
  }, { times: 1 });
  const trigger = page.locator('.rail-market');
  await trigger.focus();
  await page.keyboard.press('Enter');
  try {
    await page.getByRole('dialog', { name: '打开设置' }).waitFor();
    assert(await trigger.evaluate(node => !!node.closest('[inert]')));
  } finally {
    allow.resolve();
  }
  await row(page, 'gitee').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.settings-close').waitFor({ state: 'hidden' });
  assert(await trigger.evaluate(node => node === document.activeElement), 'Closing slow settings restores keyboard focus');
}

await runBrowser(cases.map(([label, w, h, theme, task, id, material, sample]) => [
  label, w, h, theme, async page => {
    const writes = [];
    page.on('request', r => {
      if (r.method() !== 'GET' && /\/(messages|connectors)(\/|$)/.test(new URL(r.url()).pathname)) writes.push(r.method());
    });
    await checkFirstScreen(page);
    await button(page.locator('.work-examples'), task).click();
    await page.locator('.work-sample-output').getByText(sample).waitFor();
    await capture(page, `${label}-preview`);
    const input = page.locator('#chat-composer');
    await button(page, '用我的材料').click();
    await page.waitForFunction(() => {
      const box = document.querySelector('#chat-composer');
      return box === document.activeElement && box.value.slice(box.selectionStart, box.selectionEnd).startsWith('【');
    });
    assert(!((await input.inputValue()).includes(material)));
    assert(await button(page, '发送消息').isDisabled());
    const original = await input.inputValue();
    await button(page, /用示例起草|追加示例/).click();
    const example = await input.inputValue();
    assert(example.includes(material) && !example.includes('【'), 'Switching to a complete example must clear the untouched slot');
    assert(await button(page, '发送消息').isEnabled());
    await button(page, '用我的材料').click();
    await page.waitForFunction(() => document.activeElement === document.querySelector('#chat-composer'));
    assert.equal(await input.inputValue(), original);
    await page.keyboard.insertText('这次整理我自己的内容。');
    const actual = await input.inputValue();
    assert(actual.includes('自己的内容') && !actual.includes('【'));
    await button(page, '只追加要求').click();
    await page.waitForFunction(() => document.activeElement === document.querySelector('#chat-composer'));
    assert((await input.inputValue()).startsWith(actual));
    await button(page, '追加示例').click();
    const combined = await input.inputValue();
    assert(combined.startsWith(actual) && combined.endsWith(example.slice(example.indexOf('示例材料'))));
    assert.equal(combined.split(example.split('\n')[0]).length, 2);
    await button(page, '追加示例').click();
    assert.equal(await input.inputValue(), combined);
    if (label === 'wide') {
      const stayed = await button(page, '追加示例').evaluate(async append => {
        const next = document.querySelector('.rail-market');
        append.focus();
        append.click();
        next.focus();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return document.activeElement === next;
      });
      assert(stayed, 'A pending draft selection must not steal focus from the next command');
    }
    await input.fill('');
    if (label === 'wide') await slowMarket(page);
    await button(page, '选应用资料').click();
    await page.getByRole('heading', { name: `为「${task}」选择一项资料` }).waitFor();
    const choices = await page.locator('[data-market-app]').evaluateAll(items => items.map(i => i.dataset.marketApp));
    assert.deepEqual(choices, {
      gitee: ['gitee', 'github'], wecom: ['wecom', 'feishu'], feishu: ['feishu', 'wecom-dayuan'],
    }[id]);
    await capture(page, `${label}-task`);
    await button(page, '全部插件').click();
    assert.equal(await page.locator('[data-market-app]').count(), 7);
    await closeSettings(page);
    assert.equal(await input.inputValue(), '');
    await page.locator(`[data-welcome-app="${id}"]`).click();
    await row(page, id).locator('.connector-form').waitFor();
    await capture(page, `${label}-connect`);
    await closeSettings(page);
    await button(page, '用示例起草').click();
    const draft = await page.inputValue('#chat-composer');
    assert(draft.includes(material));
    assert(!draft.includes(sample));
    assert.equal(await page.evaluate(key => localStorage.getItem(key), draftKey), draft);
    await button(page, '发送消息').click();
    await page.waitForURL('**/#settings/models');
    await closeSettings(page);
    await page.reload();
    await page.waitForFunction(text => document.querySelector('#chat-composer')?.value === text, draft);
    await market(page);
    await page.getByRole('heading', { name: '插件市场' }).waitFor();
    const search = page.getByLabel('搜索应用或技能');
    const chip = button(page.locator('.market-examples'), task);
    await chip.click();
    assert.equal(await search.inputValue(), task);
    await row(page, id).waitFor();
    await button(page.locator('.market-filters'), /技能模板/).click();
    assert.equal(await page.locator('[data-template]').count(), 1);
    await button(page.locator('.market-filters'), /应用插件/).click();
    await chip.click();
    assert.equal(await search.inputValue(), '');
    await search.fill('ＧｉＴｅｅ');
    assert.equal(await page.locator('[data-market-app]').count(), 1);
    await row(page, 'gitee').waitFor();
    await search.fill('不匹配的插件');
    await button(page, '清空筛选').waitFor();
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    await row(page, 'wecom').waitFor();
    assert.deepEqual((await page.locator('[data-market-app]').evaluateAll(items => items.slice(0, 3).map(i => i.dataset.marketApp))),
      ['wecom', 'feishu', 'gitee']);
    await capture(page, `${label}-market`);
    if (label === 'desktop') await templates(page, draft);
    else {
      await button(page.locator('.market-filters'), /技能模板/).click();
      await button(page.locator('[data-template="研发周报"]'), '追加到草稿').waitFor();
      await capture(page, `${label}-skills`);
    }
    assert.deepEqual(writes, []);
    assert.equal((await api(`/api/bots/${main.botId}/chat`)).tasks.length, 0);
  },
]));
