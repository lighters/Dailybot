// Explicit skill + source. All data stays inside the runner, including app and model responses.
import assert from 'node:assert/strict';
import { api, base, button, capture, market, row, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const endpoint = `/api/bots/${main.botId}`;
const state = () => api('/__e2e/state');
const grants = async id => (await api(endpoint + '/connectors')).grants[id].resources.sort();
const doc = (await state()).docId;
const initial = '按团队分组，标明来源。';

async function start(page, name) {
  await page.locator('#chat-composer').fill(initial);
  await market(page);
  await button(page.locator('.market-filters'), /技能模板/).click();
  const card = page.locator(`[data-template="${name}"]`);
  assert.equal(await button(card, '选应用资料').count(), 0);
  await button(card, '添加到技能库').click();
  await button(card, `为 ${main.name} 启用`).click();
  const choose = button(card, '选应用资料');
  await choose.waitFor();
  await choose.scrollIntoViewIfNeeded();
  await capture(page, name === '研发周报' ? 'enabled-skill' : 'enabled-chat');
  await choose.click();
  await page.getByRole('heading', { name: `为「${name}」选择一项资料` }).waitFor();
}

async function group(page) {
  await start(page, '群聊决策摘要');
  const area = row(page, 'feishu');
  assert.equal(await row(page, 'wecom').count(), 0);
  await area.getByText(/已授权的资料不适合/).waitFor();
  assert.equal(await area.locator('[data-market-prepare]').count(), 0);
  await button(area, '调整授权').click();
  const checkbox = area.getByRole('checkbox', { name: /周会群/ });
  await checkbox.waitFor();
  await area.getByText(/保留其他 1 项授权/).waitFor();
  assert.equal(await area.getByRole('checkbox').count(), 1);
  const paste = area.getByLabel('粘贴群链接或群 ID');
  const before = (await state()).requests;
  await paste.fill(`https://team.feishu.cn/docx/${doc}`);
  await button(area, '加入列表').click();
  await area.getByText(/没有添加这项资料/).waitFor();
  assert.deepEqual((await state()).requests, before);
  await paste.fill('');
  assert(await button(area, '保存').isDisabled());
  assert.deepEqual(await grants('feishu'), [`page:${doc}`]);
  await checkbox.check();
  await capture(page, 'guided-picker');
  await button(area, '保存').click();
  await button(area, '试读群消息').click();
  await area.locator('[data-read=read]', { hasText: '群消息' }).waitFor();
  assert.deepEqual(await grants('feishu'), ['chat:oc_1', `page:${doc}`]);
  await capture(page, 'guided-trial');
  await button(area, '附到草稿').click();
  await page.locator('.app-source-chip', { hasText: '周会群' }).waitFor();
  assert((await page.inputValue('#chat-composer')).startsWith(initial + '\n\n请用「群聊决策摘要」'));
  assert.equal((await state()).models.length, 0);
  assert.equal((await state()).sent, 0);
}

async function weekly(page) {
  await start(page, '研发周报');
  const area = row(page, 'gitee');
  await area.getByLabel('本次只读的资料').selectOption('acme/widgets');
  await button(area, '试读 Issue').click();
  await area.locator('[data-read=read]').waitFor();
  await capture(page, 'guided-repo');
  await button(area, '附到草稿').click();
  await page.locator('.app-source-chip', { hasText: 'acme/widgets' }).waitFor();
  const text = await page.inputValue('#chat-composer');
  assert(text.startsWith(initial + '\n\n请按「研发周报」'));
  assert.equal((await state()).models.length, 0);
  await page.reload();
  await page.locator('.app-source-chip', { hasText: 'acme/widgets' }).waitFor();
  assert.equal(await page.inputValue('#chat-composer'), text);
  await capture(page, 'guided-draft');
  await api('/__e2e/next/gitee', 'POST', {});
  const sent = page.waitForResponse(r => r.url().endsWith(endpoint + '/messages') && r.request().method() === 'POST');
  await button(page, '发送消息').click();
  const message = await sent;
  assert.equal(message.status(), 202);
  assert.deepEqual(message.request().postDataJSON().appSource, { connectorId: 'gitee', revision: 1, resource: 'acme/widgets' });
  const { taskId } = await message.json();
  const result = page.locator(`#task-message-${taskId}-assistant`);
  await result.locator('.message-body', { hasText: '批量导出进度' }).waitFor();
  await result.locator('.app-read-label', { hasText: '已读取' }).waitFor();
  await capture(page, 'guided-result');
  const { models, sent: outbound, unexpected } = await state();
  assert.equal(models.length, 1);
  assert(models[0].evidence);
  assert.equal(outbound, 0);
  assert.deepEqual(unexpected, []);
}

async function revoke(page) {
  await page.goto(base + '/#settings/permissions');
  const dialog = page.getByRole('alertdialog');
  const confirm = async (revision, status) => {
    const saved = page.waitForResponse(r => r.url().endsWith(endpoint + '/connectors/feishu') && r.request().method() === 'PUT');
    await button(dialog, '撤销').click();
    const result = await saved;
    assert.equal(result.status(), status);
    assert.equal(result.request().postDataJSON().expectedConnectionRevision, revision);
    await dialog.waitFor({ state: 'hidden' });
  };
  await button(page, /撤销.*飞书.*周会群/u).click();
  await dialog.waitFor();
  // Another window moves to Lark, grants the same group and document ids under that new identity.
  const old = await grants('feishu');
  await api('/api/connectors/feishu/install', 'POST', { fields: {
    app_id: 'cli_test', app_secret: 'feishu-secret-xyz', domain: 'larksuite.com',
  } });
  await api(endpoint + '/connectors/feishu', 'PUT', { resources: old, expected: await grants('feishu'), expectedConnectionRevision: 2 });
  await confirm(1, 409);
  assert.deepEqual(await grants('feishu'), old);
  const alert = page.getByText(/连接已更换，本次没有撤销/u);
  await alert.waitFor();
  const next = button(page, /撤销.*Lark.*周会群/u);
  await next.waitFor();
  await page.waitForFunction(() => {
    const rect = document.querySelector('.permissions-settings [role=alert]')?.getBoundingClientRect();
    return rect && rect.top >= 74 && rect.bottom < innerHeight;
  });
  await capture(page, 'review-new-account');
  await next.click();
  await confirm(2, 200);
  assert.deepEqual(await grants('feishu'), [`page:${doc}`]);
}

await api('/api/connectors/gitee/install', 'POST', { fields: { token: 'test-market-access' } });
await api('/api/connectors/feishu/install', 'POST', { fields: {
  app_id: 'cli_test', app_secret: 'feishu-secret-xyz', domain: 'feishu.cn',
} });
for (const [id, resources] of [['feishu', [`page:${doc}`]], ['gitee', ['acme/widgets', 'acme/docs']]]) {
  await api(`${endpoint}/connectors/${id}`, 'PUT', { resources, expected: [], expectedConnectionRevision: 1 });
}
await runBrowser([
  ['group', 375, 812, 'light', group], ['weekly', 1280, 800, 'dark', weekly], ['revoke', 375, 667, 'light', revoke],
]);
