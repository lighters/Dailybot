// No model prompt or business account. Real connector checks run against market-host's fixtures.
import assert from 'node:assert/strict';
import { api, button, capture, closeSettings, market, row, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const endpoint = `/api/bots/${main.botId}`;
const check = endpoint + '/connectors/read-check';
const catalog = () => api(endpoint + '/connectors');
const state = () => api('/__e2e/state');
const fail = status => api('/__e2e/gitee-next/' + status, 'POST', {});
const project = 'acme/widgets';
const docs = 'acme/docs';
const token = 'test-market-access';
const pageId = 'page:' + (await state()).docId;
const select = area => area.getByLabel('本次只读的资料');
async function visibleResult(area) {
  const visible = await area.locator('.market-read-check').evaluate(el => {
    const rect = el.getBoundingClientRect();
    const pane = el.closest('.settings-pane').getBoundingClientRect();
    return rect.top >= pane.top && rect.bottom <= pane.bottom;
  });
  assert(visible, 'The response to a trial read must stay in view');
}
const reconnect = async (area, revision) => {
  await button(area, '重新连接').click();
  await area.getByText(/所有助手需重新授权/u).waitFor();
  const password = area.locator('input[type=password]');
  assert.equal(await password.inputValue(), '');
  await password.fill(token);
  await button(area, '验证并连接').click();
  await button(area, '调整授权').waitFor();
  const snapshot = await catalog();
  assert.equal(snapshot.connectors.find(item => item.id === 'gitee').install.revision, revision);
  assert.deepEqual(snapshot.grants.gitee.resources.sort(), [docs, project]);
};

async function trial(page) {
  const start = await state();
  const draft = '保留输入，检查资料';
  await page.locator('#chat-composer').fill(draft);
  await market(page);
  const area = row(page, 'gitee');
  await select(area).selectOption(project);
  assert.deepEqual(await state(), start);
  const response = page.waitForResponse(r => r.url().endsWith(check));
  await button(area, '试读 Issue').click();
  const read = await response;
  assert.deepEqual(read.request().postDataJSON(), { connectorId: 'gitee', resource: project, revision: 1 });
  assert(!(await read.text()).includes('批量导出进度'));
  await area.locator('[data-read=read]', { hasText: 'Issue 列表' }).waitFor();
  assert.equal(await area.getByRole('link', { name: '打开仓库' }).getAttribute('href'), 'https://gitee.com/' + project);
  await visibleResult(area);
  await capture(page, 'test-read');
  await select(area).selectOption(docs);
  assert.equal(await area.locator('[data-read]').count(), 0);
  await button(area, '试读 Issue').click();
  await area.locator('[data-read=empty]', { hasText: '未找到 Issue' }).waitFor();
  assert.equal(await area.getByRole('link', { name: '打开仓库' }).count(), 0);
  await fail(403);
  await button(area, '再次试读').click();
  await area.getByRole('alert').waitFor();
  assert.equal(await button(area, '重新连接').count(), 0);
  assert.equal(await select(area).inputValue(), docs);
  await visibleResult(area);
  await capture(page, 'test-denied');
  await fail(503);
  await button(area, '再次试读').click();
  await area.getByText(/暂时无法访问/u).waitFor();
  await fail(401);
  await button(area, '再次试读').click();
  await area.getByText(/连接已失效/u).waitFor();
  assert(await button(area, '附到草稿').isDisabled());
  await visibleResult(area);
  await capture(page, 'test-expired');
  await reconnect(area, 2);
  await closeSettings(page);
  assert.equal(await page.inputValue('#chat-composer'), draft);
}

async function phone(page) {
  await market(page);
  const area = row(page, 'feishu');
  await select(area).selectOption(pageId);
  await button(area, '试读正文').click();
  await area.locator('[data-read=read]', { hasText: '文档正文' }).waitFor();
  assert.equal(await area.getByRole('link', { name: '打开文档' }).count(), 0);
  await select(area).selectOption('chat:oc_1');
  await button(area, '试读群消息').click();
  const proof = area.locator('[data-read=read]', { hasText: '群消息' });
  await proof.waitFor();
  assert.equal(await proof.getByRole('link').getAttribute('href'), 'https://applink.feishu.cn/client/chat/open?openChatId=oc_1');
  await visibleResult(area);
  await capture(page, 'test-phone');
  await closeSettings(page);
  await market(page);
  assert.equal(await area.locator('[data-read]').count(), 0);
}

async function switching(page) {
  await market(page);
  const area = row(page, 'gitee');
  await select(area).selectOption(project);
  const blocked = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**' + check, async route => {
    const response = await route.fetch();
    blocked.resolve();
    await release.promise;
    await route.fulfill({ response }).catch(() => {}); // selection cancels the pending read
  });
  try {
    await button(area, '试读 Issue').click();
    await blocked.promise;
    assert(await button(area, '起草任务').isDisabled());
    await select(area).selectOption(docs);
    await select(area).selectOption(project);
    await button(area, '试读 Issue').waitFor();
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
  assert.equal(await area.locator('[data-read]').count(), 0);
  await button(area, '试读 Issue').click();
  await area.locator('[data-read=read]').waitFor();
  await fail(401);
  await button(area, '调整授权').click();
  await reconnect(area, 3);
  await closeSettings(page);
  const url = 'https://gitee.com/acme/other';
  await page.locator('#chat-composer').fill(url);
  await button(page, '选择资料').click();
  await fail(401);
  await button(area, '核对链接').click();
  await reconnect(area, 4);
  await closeSettings(page);
  assert.equal(await page.inputValue('#chat-composer'), url);
}

await api('/api/connectors/gitee/install', 'POST', { fields: { token } });
await api('/api/connectors/feishu/install', 'POST', { fields: {
  app_id: 'cli_test', app_secret: 'feishu-secret-xyz', domain: 'feishu.cn',
} });
await api(endpoint + '/connectors/gitee', 'PUT', { resources: [docs, project], expected: [], expectedConnectionRevision: 1 });
await api(endpoint + '/connectors/feishu', 'PUT', { resources: [pageId, 'chat:oc_1'], expected: [], expectedConnectionRevision: 1 });
await runBrowser([
  ['trial', 1280, 820, 'light', trial],
  ['phone', 375, 667, 'dark', phone],
  ['switching', 1440, 900, 'light', switching],
]);
const end = await state();
assert.equal(end.models.length, 0);
assert.equal(end.sent, 0);
assert.deepEqual(end.unexpected, []);
assert.equal((await api(endpoint + '/chat')).tasks.length, 0);
