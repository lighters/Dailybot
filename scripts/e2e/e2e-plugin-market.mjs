import assert from 'node:assert/strict';
import { api, button, capture, closeSettings, confirmFixtureScan, market, row, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const endpoint = `/api/bots/${main.botId}`;
const messages = `${endpoint}/messages`;
const composer = '#chat-composer';
const state = () => api('/__e2e/state');
const catalog = () => api(`${endpoint}/connectors`);
const stats = await state();
const next = id => api(`/__e2e/next/${id}`, 'POST', {});
const edit = (page, id) => page.locator(`[data-connector-edit="${id}"]`).click();
const add = (page, id) => page.locator(`[data-market-grant="${id}"]`).click();
const prepare = (page, id) => page.locator(`[data-market-prepare="${id}"]`);
const response = (page, path, method) => page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === method);
const message = page => response(page, messages, 'POST');
const checkbox = (where, text) => where.locator('.connector-picker label', { hasText: text }).getByRole('checkbox');
const selectBot = (page, id) => page.locator(`.bot-item[data-bot-id="${id}"]`).click();

async function paste(where, link) {
  await where.locator('.connector-picker-paste input').fill(link);
  await button(where, '加入列表').click();
}

async function save(page, id, resources, revision = 1) {
  const saving = response(page, `${endpoint}/connectors/${id}`, 'PUT');
  await button(row(page, id), '保存').click();
  const result = await saving;
  assert.equal(result.status(), 200);
  const entry = (await catalog()).grants[id];
  assert.deepEqual(entry.resources.sort(), [...resources].sort());
  assert.equal(result.request().postDataJSON().expectedConnectionRevision, revision);
  await prepare(page, id).waitFor();
}

async function send(page, id, resource, name, answer, revision = 1) {
  const before = (await state()).models.length;
  await next(id);
  const posted = message(page);
  await button(page, '发送消息').click();
  const result = await posted;
  assert.equal(result.status(), 202);
  assert.deepEqual(result.request().postDataJSON().appSource, { connectorId: id, resource, revision });
  const task = await result.json();
  assert.equal(task.appSourceReceipt.service, name);
  await page.locator(`#task-message-${task.taskId}-user .message-app-source`, { hasText: name }).waitFor();
  await page.locator(`#task-message-${task.taskId}-assistant .message-body`, { hasText: answer }).waitFor();
  const proof = page.locator(`#task-message-${task.taskId}-assistant .app-read-timeline`);
  await proof.locator('.app-read-label', { hasText: '已读取' }).waitFor();
  assert((await proof.innerText()).includes(name));
  const original = proof.getByRole('link');
  if (id === 'wecom') assert.equal(await original.getAttribute('href'), 'https://doc.weixin.qq.com/doc/doc_1');
  if (id === 'gitee') assert.equal(await original.getAttribute('href'), 'https://gitee.com/acme/widgets');
  if (id === 'feishu') assert.equal(await original.count(), 0); // A doc ID alone does not prove a tenant host.
  await proof.locator('summary').click();
  await proof.locator('[data-app-read=read]').waitFor();
  await capture(page, id + '-proof');
  await proof.locator('summary').click();
  await page.locator('.app-source-chip').waitFor({ state: 'hidden' });
  const { models, sent, unexpected } = await state();
  assert.equal(models.length, before + 1);
  assert.equal(sent, 0);
  assert.deepEqual(unexpected, []);
  const last = models.at(-1);
  assert(last.evidence && last.tools.includes(last.name), `${id}: fixture was not read through the selected tool`);
  assert(last.tools.every(tool => tool.startsWith(id + '_') || [
    'publish_page', 'ask_user', 'use_skill', 'library_search', 'library_read',
  ].includes(tool)));
  assert(!last.tools.some(tool => /_send_|_create_|_comment/.test(tool)));
  await capture(page, `${id}-result`);
}

async function connectSuggestions(page) {
  const hint = page.getByRole('group', { name: '应用连接建议' });
  for (const text of ['不要连接企微', '飞书会议都有哪些？', '添加 Gitee 和其他应用']) {
    await page.fill(composer, text);
    assert.equal(await hint.count(), 0);
  }
  const before = await state();
  for (const [text, id] of [['帮我连接企业微信', 'wecom'], ['如何接入 Lark？', 'feishu'], ['添加 Gitee', 'gitee']]) {
    await page.fill(composer, text);
    await hint.waitFor();
    if (id === 'wecom') await capture(page, 'connect-request');
    await button(hint, '打开设置').click();
    const area = row(page, id);
    await area.locator('form').waitFor();
    if (id === 'feishu') assert.equal(await area.getByLabel('服务域').inputValue(), 'larksuite.com');
    if (id === 'wecom') await button(area, '扫码登录').waitFor();
    await closeSettings(page);
    assert.equal(await page.inputValue(composer), text);
  }
  await page.fill(composer, '@Lark');
  await page.getByRole('option', { name: /Lark/u }).click();
  assert.equal(await row(page, 'feishu').getByLabel('服务域').inputValue(), 'larksuite.com');
  await closeSettings(page);
  assert.equal(await page.inputValue(composer), '@Lark');
  assert.deepEqual(await state(), before);
  assert.equal((await api(endpoint + '/chat')).tasks.length, 0);
}

async function connectedRequest(page) {
  const before = await state();
  const hint = page.getByRole('group', { name: '应用连接建议' });
  await page.fill(composer, '@飞书');
  const option = page.getByRole('option', { name: /核对账号/u });
  await option.waitFor();
  await capture(page, 'other-service');
  await option.click();
  const area = row(page, 'feishu');
  await area.getByText(/核对账号后/u).waitFor();
  assert.equal(await prepare(page, 'feishu').count(), 0);
  await closeSettings(page);
  await page.fill(composer, '连接 Lark');
  await button(hint, '打开设置').click();
  await button(area, '起草任务').click();
  await page.locator('.app-source-chip', { hasText: 'Lark' }).waitFor();
  const draft = await page.inputValue(composer);
  assert(draft.length > 20 && !draft.includes('连接 Lark'));
  assert.deepEqual(await state(), before);
}

async function credentialFailure(page, id, field, enter = false) {
  const area = row(page, id);
  await field.fill('synthetic-rejected');
  const failed = response(page, `/api/connectors/${id}/install`, 'POST');
  if (enter) await field.press('Enter');
  else await button(area, '验证并连接').click();
  assert(!(await failed).ok());
  const warning = area.getByRole('alert');
  await warning.waitFor();
  await button(area, '验证并连接').waitFor();
  assert.equal(await field.inputValue(), 'synthetic-rejected');
  await capture(page, id + '-failed');
  for (const item of [warning, button(area, '验证并连接')]) {
    const bounds = await item.evaluate(el => {
      const pane = el.closest('.settings-pane').getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return [box.top, box.bottom, Math.max(0, pane.top), Math.min(innerHeight, pane.bottom)];
    });
    const [top, bottom, start, end] = bounds;
    assert(top >= start - 1 && bottom <= end + 1, id + ' feedback and retry should be visible ' + bounds);
  }
}

async function gitee(page) {
  await page.fill(composer, '只看尚未关闭的导出问题。');
  await market(page);
  await edit(page, 'gitee');
  const area = row(page, 'gitee');
  const field = area.locator('input[type=password]');
  await credentialFailure(page, 'gitee', field);
  await field.fill('test-market-access');
  await button(area, '验证并连接').click();
  await add(page, 'gitee');
  await button(area, '加载更多').click();
  await checkbox(area, 'acme/docs').waitFor();
  const search = area.getByLabel('搜索已加载的内容');
  await search.fill('ＤＯＣＳ acme');
  await checkbox(area, 'acme/docs').check();
  await paste(area, 'https://gitee.com/acme/widgets/issues/I987?from=share#private');
  await area.locator('.connector-picker label:has(input:checked)', { hasText: 'acme/widgets' }).waitFor();
  await button(area, '只看已选').click();
  assert.equal(await area.getByRole('checkbox').count(), 2);
  assert(!(await area.innerText()).includes('private'));
  await capture(page, 'gitee-picker');
  await save(page, 'gitee', ['acme/widgets', 'acme/docs']);
  assert(await prepare(page, 'gitee').isDisabled());
  await area.getByLabel('本次只读的资料').selectOption('acme/widgets');
  await prepare(page, 'gitee').click();
  assert.equal(await page.inputValue(composer), '只看尚未关闭的导出问题。');
  await page.reload();
  await page.locator('.app-source-chip', { hasText: 'acme/widgets' }).waitFor();
  assert.equal(await page.inputValue(composer), '只看尚未关闭的导出问题。');
  assert.equal((await api(endpoint + '/chat')).tasks.length, 0);
  await capture(page, 'gitee-draft');
  await send(page, 'gitee', 'acme/widgets', 'Gitee', '批量导出进度');
  assert.deepEqual((await state()).gitee.filter(path => path.endsWith('/issues')), ['/repos/acme/widgets/issues']);
}

async function lark(page) {
  await market(page);
  await edit(page, 'feishu');
  const area = row(page, 'feishu');
  const domain = area.getByLabel('服务域');
  const id = area.getByLabel('App ID');
  const secret = area.getByLabel('App Secret');
  await id.fill('cli_example');
  await secret.fill('synthetic-not-sent');
  assert.equal(await domain.inputValue(), 'feishu.cn');
  await domain.selectOption('larksuite.com');
  assert.equal(await id.inputValue(), '');
  assert.equal(await secret.inputValue(), '');
  assert(await area.locator('a[href*="open.larksuite.com"]').count());
  await capture(page, 'lark-domain');
  await id.fill('cli_test');
  await page.setViewportSize({ width: 375, height: 667 });
  await credentialFailure(page, 'feishu', secret, true);
  await page.setViewportSize({ width: 375, height: 812 });
  await secret.fill('feishu-secret-xyz');
  await button(area, '验证并连接').click();
  await add(page, 'feishu');
  const doc = stats.docId;
  await paste(area, `https://team.feishu.cn/docx/${doc}`);
  await area.getByRole('alert').waitFor();
  assert.equal(await area.locator('input:checked').count(), 0);
  await paste(area, `https://team.larksuite.com/docx/${doc}`);
  await area.locator('.connector-picker label:has(input:checked)', { hasText: '周报' }).waitFor();
  await save(page, 'feishu', [`page:${doc}`]);
  assert.deepEqual((await state()).domains, ['open.larksuite.com']);
  await capture(page, 'lark-grant');
  await prepare(page, 'feishu').click();
  await page.locator('.app-source-chip', { hasText: 'Lark' }).waitFor();
  assert((await page.inputValue(composer)).includes('文档'));
  await send(page, 'feishu', `page:${doc}`, 'Lark', '资料中列出了本周计划');
  assert.equal((await state()).requests.filter(path => path.endsWith('/raw_content')).length, 1);
}

async function wecom(page) {
  await market(page);
  await edit(page, 'wecom');
  const area = row(page, 'wecom');
  await button(area, '扫码登录').click();
  const dialog = page.getByRole('alertdialog', { name: '安装企业微信连接组件？' });
  await dialog.waitFor();
  assert.equal((await state()).downloads, 0);
  await button(dialog, '安装并继续').click();
  await area.getByRole('img', { name: /登录二维码/ }).waitFor({ timeout: 20000 });
  assert.equal((await state()).downloads, 1);
  confirmFixtureScan();
  await area.getByText('已连接 · 张三').waitFor({ timeout: 15000 });
  await add(page, 'wecom');
  await checkbox(area, '文档 · 周报').check();
  await capture(page, 'wecom-picker');
  await save(page, 'wecom', ['page:doc_1']);
  await button(area, '试读正文').click();
  await area.locator('[data-read=read]', { hasText: '已读取 文档正文' }).waitFor();
  assert.equal(await area.getByRole('link', { name: '打开文档' }).getAttribute('href'), 'https://doc.weixin.qq.com/doc/doc_1');
  assert.equal((await state()).models.length, 2);
  await capture(page, 'wecom-check');
  await prepare(page, 'wecom').click();
  await page.locator('.app-source-chip', { hasText: '文档 · 周报' }).waitFor();
  assert(!(await page.inputValue(composer)).includes('表格'));
  await send(page, 'wecom', 'page:doc_1', '企业微信', '本周已经接入企业微信');
  await market(page);
  await prepare(page, 'wecom').click();
  const draft = await page.inputValue(composer);
  await api(endpoint + '/connectors/wecom', 'PUT', { resources: [], expected: ['page:doc_1'], expectedConnectionRevision: 1 });
  const denied = message(page);
  const count = (await state()).models.length;
  await button(page, '发送消息').click();
  assert.equal((await denied).status(), 409);
  await page.locator('.app-source-chip', { hasText: '应用授权已变化' }).waitFor();
  assert.equal(await page.inputValue(composer), draft);
  assert.equal((await state()).models.length, count);
  assert.equal((await api(endpoint + '/chat')).tasks.length, 3);
  await capture(page, 'wecom-revoked');
}

async function lateReceipt(page) {
  const waiting = new Set();
  // Keep interception active while Fastify and SSE can start new loads in the same tick as a delayed response.
  await page.route('**/api/**', route => route.continue());
  page.on('request', request => {
    if (request.resourceType() === 'fetch') waiting.add(request);
  });
  for (const event of ['requestfinished', 'requestfailed']) page.on(event, request => waiting.delete(request));
  for (const returnEarly of [false, true]) {
    await market(page);
    await row(page, 'gitee').getByLabel('本次只读的资料').selectOption('acme/widgets');
    await prepare(page, 'gitee').click();
    await page.fill(composer, returnEarly ? '再核导出状态' : '确认尚未关闭的 Issue');
    await next('gitee');
    const allow = Promise.withResolvers();
    const arrived = Promise.withResolvers();
    await page.route(`**${messages}`, async route => {
      const answer = await route.fetch();
      arrived.resolve(answer.status());
      await allow.promise;
      await route.fulfill({ response: answer });
    }, { times: 1 });
    const posted = message(page);
    await button(page, '发送消息').click();
    try {
      assert.equal(await arrived.promise, 202);
      await selectBot(page, stats.otherId);
      await page.locator('.app-source-chip').waitFor({ state: 'hidden' });
      if (returnEarly) {
        await selectBot(page, main.botId);
        await page.locator('.app-source-chip').waitFor();
      }
    } finally {
      allow.resolve();
    }
    const task = await (await posted).json();
    await page.locator(composer + ':enabled').waitFor().catch(error => {
      console.error('Requests still waiting:', [...waiting].map(r => new URL(r.url()).pathname));
      throw error;
    });
    if (!returnEarly) await selectBot(page, main.botId);
    await page.locator(`#task-message-${task.taskId}-assistant .message-body`, { hasText: '批量导出进度' }).waitFor();
    await page.waitForFunction(id => localStorage.getItem('dailybot.selected') === id, main.botId);
    await page.locator('.app-source-chip').waitFor({ state: 'hidden' });
    assert.equal(await page.inputValue(composer), '');
    assert.deepEqual(await page.evaluate(id => ['draft', 'draftApp', 'pending'].map(k => localStorage.getItem(`dailybot.${k}.${id}`)),
      main.botId), [null, null, null]);
  }
  assert.equal((await api(endpoint + '/chat')).tasks.length, 5);
}

async function feishu(page) {
  await market(page);
  const area = row(page, 'feishu');
  await edit(page, 'feishu');
  const domain = area.getByLabel('服务域');
  assert.equal(await domain.inputValue(), 'larksuite.com');
  await domain.selectOption('feishu.cn');
  await area.getByText(/原服务的授权和待确认操作将失效/).waitFor();
  await area.getByLabel('App ID').fill('cli_test');
  await area.getByLabel('App Secret').fill('feishu-secret-xyz');
  await button(area, '验证并连接').click();
  await add(page, 'feishu');
  const doc = stats.docId;
  assert.deepEqual((await catalog()).grants.feishu?.resources ?? [], []);
  await checkbox(area, '文档 · 周报').check();
  await save(page, 'feishu', [`page:${doc}`], 2);
  assert.deepEqual((await state()).domains, ['open.larksuite.com', 'open.feishu.cn']);
  await prepare(page, 'feishu').click();
  await page.locator('.app-source-chip', { hasText: '飞书' }).waitFor();
  await send(page, 'feishu', `page:${doc}`, '飞书', '资料中列出了本周计划', 2);
  await market(page);
  await button(page.locator('.market-filters'), /已连接/).click();
  assert.equal(await page.locator('[data-market-app]').count(), 3);
  await capture(page, 'connected');
  await closeSettings(page);
}

async function lostReceipt(page) {
  await market(page);
  await row(page, 'gitee').getByLabel('本次只读的资料').selectOption('acme/widgets');
  await prepare(page, 'gitee').click();
  await page.fill(composer, '帮我核对这个仓库的导出问题');
  await next('gitee');
  let original;
  await page.route(`**${messages}`, async route => {
    if (original) return route.continue();
    original = route.request().postDataJSON();
    const result = await route.fetch();
    assert.equal(result.status(), 202);
    await route.abort('connectionreset');
  });
  const failed = page.waitForEvent('requestfailed', r => r.url().endsWith(messages));
  await button(page, '发送消息').click();
  await failed;
  await page.reload();
  await page.locator('.app-source-chip', { hasText: 'acme/widgets' }).waitFor();
  const sent = message(page);
  await button(page, '发送消息').click();
  const replay = await sent;
  assert.equal(replay.status(), 202);
  assert.deepEqual(replay.request().postDataJSON(), original);
  await page.locator('.app-source-chip').waitFor({ state: 'hidden' });
  const chat = await api(endpoint + '/chat');
  assert.equal(chat.tasks.filter(task => task.prompt === original.content).length, 1);
  assert.equal(chat.tasks.length, 7);
}

async function slowSidebar(page) {
  await market(page);
  await prepare(page, 'feishu').click();
  await page.fill(composer, '用刚才的计划提取待办');
  await next('feishu');
  const allow = Promise.withResolvers();
  const hold = async route => {
    await allow.promise;
    await route.continue();
  };
  await page.route('**/api/status', hold);
  const held = page.waitForRequest(r => r.url().endsWith('/api/status'));
  try {
    const posted = message(page);
    await button(page, '发送消息').click();
    const receipt = await posted;
    assert.equal(receipt.status(), 202);
    await held;
    await page.locator(composer + ':enabled').waitFor({ timeout: 2000 });
    await page.locator(`#task-message-${(await receipt.json()).taskId}-user`).waitFor({ timeout: 2000 });
    await page.fill(composer, '下一条不需要应用');
    assert(!await page.locator('.app-source-chip').count());
  } finally {
    allow.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
  assert.equal(await page.inputValue(composer), '下一条不需要应用');
}

await runBrowser([
  ['connect', 375, 667, 'dark', connectSuggestions],
  ['gitee', 1280, 720, 'light', gitee],
  ['lark', 375, 812, 'light', lark],
  ['connected', 1280, 768, 'light', connectedRequest],
  ['wecom', 1440, 900, 'dark', wecom],
  ['receipts', 1280, 720, 'light', lateReceipt],
  ['feishu', 1440, 900, 'light', feishu],
  ['lost', 1280, 720, 'light', lostReceipt],
  ['sidebar', 1280, 720, 'light', slowSidebar],
]);
