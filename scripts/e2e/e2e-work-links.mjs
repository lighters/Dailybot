import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, button, capture, closeSettings, row, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const state = () => api('/__e2e/state');
const endpoint = `/api/bots/${main.botId}/connectors`;
const grants = async id => (await api(endpoint)).grants[id]?.resources ?? [];
const composer = page => page.locator('#chat-composer');
const hint = page => page.getByRole('group', { name: '草稿中的工作链接' });
const linkArea = page => page.getByRole('group', { name: '草稿链接授权' });
const hidden = element => element.waitFor({ state: 'hidden' });
const source = page => page.evaluate(id => JSON.parse(localStorage.getItem(`dailybot.draftApp.${id}`)), main.botId);
const issue = 'https://gitee.com/acme/widgets/issues/I987';
const ask = '请核对' + issue + '?from=share#pos，最新负责人是谁？';

async function review(page, id, url, title) {
  const verified = page.waitForRequest(r => r.url().endsWith(`/api/connectors/${id}/resources/check`));
  const area = linkArea(page);
  await button(area, '核对链接').click();
  const payload = (await verified).postDataJSON();
  assert.deepEqual(payload, { input: url, expectedConnectionRevision: 1 });
  await button(area, /授权给/u).waitFor();
  assert((await area.innerText()).includes(title));
}
async function accept(page, id, resource, text) {
  const current = await grants(id);
  assert(!current.includes(resource));
  await button(linkArea(page), /授权给/u).click();
  await button(row(page, id), '附到草稿').waitFor();
  assert.deepEqual((await grants(id)).sort(), [...current, resource].sort());
  assert.equal(await source(page), null);
  await button(row(page, id), '附到草稿').click();
  await page.locator('.app-source-chip').waitFor();
  assert.deepEqual(await source(page), { connectorId: id, resource, revision: 1 });
  assert.equal(await composer(page).inputValue(), text);
}

async function gitee(page) {
  const input = composer(page);
  for (const text of [issue + ' ' + issue, 'https://gitee.com.example/acme/widgets', 'https://gitee.com/acme/../widgets']) {
    await input.fill(text);
    assert.equal(await hint(page).count(), 0);
  }
  await input.fill(ask);
  await button(hint(page), '连接应用').waitFor();
  assert.deepEqual((await state()).gitee, []);
  await capture(page, 'link-gitee');
  await button(hint(page), '连接应用').click();
  const area = row(page, 'gitee');
  await area.locator('input[type=password]').fill('test-market-access');
  await button(area, '验证并连接').click();
  await button(linkArea(page), '核对链接').waitFor();
  assert.deepEqual(await grants('gitee'), []);
  assert.deepEqual((await state()).gitee, ['/user']);
  await review(page, 'gitee', issue, '整个仓库');
  await capture(page, 'link-review');
  assert.deepEqual((await state()).gitee, ['/user', '/repos/acme/widgets']);
  assert.deepEqual(await grants('gitee'), []);
  await button(linkArea(page), '取消').click();
  await closeSettings(page);
  assert.equal(await input.inputValue(), ask);
  assert.deepEqual(await grants('gitee'), []);
  await api(endpoint + '/gitee', 'PUT', { resources: ['acme/docs'], expected: [], expectedConnectionRevision: 1 });
  await button(hint(page), '选择资料').click();
  // A sole other repo must never be suggested in place of the link.
  assert.equal(await button(area, '附到草稿').count(), 0);
  await review(page, 'gitee', issue, 'acme/widgets');
  await accept(page, 'gitee', 'acme/widgets', ask);
  const ready = await state();
  assert.equal(ready.models.length, 0);
  await button(page, '恢复常规权限').click();
  await button(hint(page), '只读引用').waitFor();
  await capture(page, 'link-available');
  await button(hint(page), '只读引用').click();
  await page.locator('.app-source-chip', { hasText: 'acme/widgets' }).waitFor();
  assert.deepEqual((await state()).gitee, ready.gitee);
  await api('/__e2e/next/issue', 'POST', {});
  await button(page, '发送消息').click();
  await page.locator('.message-body', { hasText: '小林在跟进批量导出进度' }).waitFor();
  const after = await state();
  assert(after.models.at(-1).evidence);
  assert.deepEqual(after.gitee.slice(ready.gitee.length),
    ['/repos/acme/widgets/issues/I987', '/repos/acme/widgets/issues/I987/comments']);
  const proof = page.getByRole('group', { name: '应用读取记录' });
  const original = proof.getByRole('link', { name: '打开 Issue' });
  assert.equal(await original.getAttribute('href'), issue);
  await capture(page, 'link-read');
  // Follow the exact link without letting the E2E leave this browser's local fixtures.
  let intercepted = '';
  const intercept = route => {
    intercepted = route.request().url();
    return route.fulfill({ contentType: 'text/plain; charset=utf-8', body: 'Synthetic Issue I987' });
  };
  await page.context().route('https://gitee.com/**', intercept);
  const opened = page.waitForEvent('popup');
  await original.click();
  const detail = await opened;
  detail.setDefaultTimeout(8000);
  await detail.getByText('Synthetic Issue I987').waitFor();
  assert.equal(intercepted, issue);
  assert.equal(detail.url(), issue);
  await detail.close();
  await page.context().unroute('https://gitee.com/**', intercept);
  await page.reload();
  await original.waitFor();
  await button(page, '保存为成果').click();
  await page.locator('.page-card-open').first().waitFor();
  const reader = await page.context().newPage();
  reader.setDefaultTimeout(8000);
  await reader.goto(page.url());
  await reader.locator('.page-card-open').first().click();
  const pageProof = reader.locator('.page-app-reads');
  assert.equal(await pageProof.getByRole('link').getAttribute('href'), issue);
  await capture(reader, 'link-page-proof');
  const mine = page.locator('.message.user').last();
  await mine.locator('.message-body').hover();
  await button(mine, '更多操作').click();
  await page.getByRole('menuitem', { name: '撤回这条消息' }).click();
  await button(page.getByRole('alertdialog'), '撤回').click();
  await hidden(proof);
  await hidden(page.locator('.message-app-source'));
  await hidden(pageProof);
  await hidden(reader.locator('.page-stage'));
  await reader.close();
  await page.reload();
  await page.locator('.reply-to-recalled').waitFor();
  assert.equal(await proof.count(), 0);
}

async function interrupted(page) {
  const text = '帮我读 https://gitee.com/acme/docs';
  const url = 'https://gitee.com/acme/docs';
  await api(endpoint + '/gitee', 'PUT', {
    resources: ['acme/widgets'], expected: await grants('gitee'), expectedConnectionRevision: 1,
  });
  await composer(page).fill(text);
  await button(hint(page), '选择资料').click();
  const area = linkArea(page);
  const response = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  const released = Promise.withResolvers();
  const routeMatch = '**/api/connectors/gitee/resources/check';
  await page.route(routeMatch, async route => {
    const checked = await route.fetch();
    response.resolve();
    await unblock.promise;
    await route.fulfill({ response: checked });
    released.resolve();
  });
  await button(area, '核对链接').click();
  try {
    await response.promise;
    await button(area, '取消').click();
  } finally {
    unblock.resolve();
    await released.promise;
    await page.unroute(routeMatch);
  }
  await button(area, '核对链接').waitFor();
  assert.equal(await button(area, /授权给/u).count(), 0);
  assert.deepEqual(await grants('gitee'), ['acme/widgets']);
  await review(page, 'gitee', url, 'acme/docs');
  // The server accepted the new grant, but the client did not receive the response.
  let writes = 0;
  await page.route('**' + endpoint + '/gitee', async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    writes++;
    const received = await route.fetch();
    assert(received.ok());
    await route.abort('connectionreset');
  });
  await button(area, /授权给/u).click();
  await area.getByRole('alert').waitFor();
  assert.equal(await source(page), null);
  await button(area, '刷新授权').click();
  await button(row(page, 'gitee'), '附到草稿').click();
  assert.equal(writes, 1);
  assert.equal((await source(page)).resource, 'acme/docs');
  assert.equal(await composer(page).inputValue(), text);
  assert.equal((await state()).models.length, 1);
}

async function lark(page) {
  const doc = (await state()).docId;
  const url = `https://team.larksuite.com/docx/${doc}`;
  const text = `整理这份材料 （${url}?ref=ignored）`;
  await composer(page).fill(text);
  await button(hint(page), '连接应用').click();
  const area = row(page, 'feishu');
  assert.equal(await area.getByLabel('服务域').inputValue(), 'larksuite.com');
  await area.getByLabel('App ID').fill('cli_test');
  await area.getByLabel('App Secret').fill('feishu-secret-xyz');
  await button(area, '验证并连接').click();
  await review(page, 'feishu', url, '周报');
  await capture(page, 'link-lark');
  await accept(page, 'feishu', 'page:' + doc, text);
  await button(page, '恢复常规权限').click();
  const before = await state();
  await composer(page).fill(text.replace('larksuite.com', 'feishu.cn'));
  await button(hint(page), '查看连接').click();
  await area.getByText(/服务域不同/u).waitFor();
  assert.equal(await button(area, '核对链接').count(), 0);
  assert.equal(await button(area, '附到草稿').count(), 0);
  assert.deepEqual((await state()).requests, before.requests);
  await capture(page, 'link-other-domain');
  await closeSettings(page);
  const group = 'https://applink.larksuite.com/client/chat/open?openChatId=oc_1';
  await composer(page).fill(group);
  await button(hint(page), '选择资料').click();
  await review(page, 'feishu', group, '周会群');
  await accept(page, 'feishu', 'chat:oc_1', group);
  await page.locator('.app-source-chip', { hasText: '周会群' }).waitFor();
  await button(page, '恢复常规权限').click();
  // A different wiki link can point to a document that was already granted.
  let writes = 0;
  page.on('request', r => { if (r.method() === 'PUT' && r.url().endsWith('/connectors/feishu')) writes++; });
  const alias = 'https://team.larksuite.com/wiki/' + (await state()).wikiAlias;
  await composer(page).fill(alias);
  await button(hint(page), '选择资料').click();
  await button(linkArea(page), '核对链接').click();
  await button(area, '附到草稿').click();
  await page.locator('.app-source-chip').waitFor();
  assert.equal((await source(page)).resource, 'page:' + doc);
  assert.equal(writes, 0);
  assert.deepEqual((await state()).domains, ['open.larksuite.com']);
}

async function wecom(page) {
  const url = 'https://doc.weixin.qq.com/doc/doc_1';
  const text = '整理文档 ' + url + '?test=ignored';
  await composer(page).fill(text);
  await button(hint(page), '连接应用').click();
  const area = row(page, 'wecom');
  await button(area, '扫码登录').click();
  const dialog = page.getByRole('alertdialog', { name: '安装企业微信连接组件？' });
  await dialog.waitFor();
  assert.equal((await state()).downloads, 0);
  await button(dialog, '安装并继续').click();
  await area.getByRole('img', { name: /登录二维码/ }).waitFor({ timeout: 20000 });
  const generations = join(process.env.DAILYBOT_E2E_DATA_DIR, 'connector-state', 'wecom', 'generations');
  const waiting = readdirSync(generations).map(id => join(generations, id)).filter(dir => existsSync(join(dir, 'login-qr.png')));
  assert.equal(waiting.length, 1);
  writeFileSync(join(waiting[0], 'auth', 'scanned'), '');
  await area.getByText('已连接 · 张三').waitFor({ timeout: 15000 });
  await review(page, 'wecom', url, '周报');
  await accept(page, 'wecom', 'page:doc_1', text);
  await page.locator('.app-source-chip', { hasText: '文档 · 周报' }).waitFor();
  await capture(page, 'link-wecom');
  await button(page, '恢复常规权限').click();
  await composer(page).fill(url.replace('/doc/', '/sheet/'));
  await button(hint(page), '选择资料').click();
  await area.getByText(/类型不一致/u).waitFor();
  assert.equal(await button(area, '附到草稿').count(), 0);
  const end = await state();
  assert.equal(end.models.length, 1);
  assert.equal(end.sent, 0);
  assert.deepEqual(end.unexpected, []);
}

async function wiki(page) {
  const before = await state();
  const url = 'https://team.larksuite.com/wiki/' + before.wikiNode;
  const text = '帮我整理 ' + url + '?from=share#top';
  await composer(page).fill(text);
  await button(hint(page), '选择资料').click();
  await review(page, 'feishu', url, '知识库周报');
  await capture(page, 'link-wiki');
  // The node changes after review. Only the reviewed document may be granted or read.
  await api('/__e2e/wiki/move', 'POST', {});
  await accept(page, 'feishu', 'page:' + before.wikiDoc, text);
  await api('/__e2e/next/wiki', 'POST', {});
  await button(page, '发送消息').click();
  await page.locator('.message-body', { hasText: '知识库周报已完成验收。' }).waitFor();
  const after = await state();
  const paths = after.requests.slice(before.requests.length);
  assert.equal(paths.filter(path => path.endsWith('/get_node')).length, 1);
  assert.deepEqual(paths.filter(path => path.endsWith('/raw_content')), [`/docx/v1/documents/${before.wikiDoc}/raw_content`]);
  assert(after.models.at(-1).evidence);
  assert.equal(after.sent, 0);
  await capture(page, 'link-wiki-read');
  // A new paste requires fresh review, even if the node still looks the same.
  await composer(page).fill(text);
  await button(hint(page), '选择资料').click();
  await button(linkArea(page), '核对链接').click();
  await button(row(page, 'feishu'), '附到草稿').click();
  await page.locator('.app-source-chip').waitFor();
  assert.equal((await source(page)).resource, 'page:' + before.docId);
  assert.deepEqual((await state()).unexpected, []);
}

await runBrowser([
  ['gitee', 1280, 800, 'light', gitee],
  ['interrupted', 1280, 800, 'dark', interrupted],
  ['lark', 375, 667, 'dark', lark],
  ['wecom', 1440, 900, 'light', wecom],
  ['wiki', 1280, 800, 'light', wiki],
]);
