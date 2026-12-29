// Real product events, pending panel and connector checks. Only market-host's Gitee and model fixtures are used.
import assert from 'node:assert/strict';
import { api, button, capture, closeSettings, confirmFixtureScan, row, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const endpoint = '/api/bots/' + main.botId;
const project = 'acme/widgets';
const source = { connectorId: 'gitee', resource: project, revision: 1 };
const token = 'test-market-access';
const state = () => api('/__e2e/state');
const tick = () => api('/__e2e/tick/' + main.botId, 'POST', {});
const fail = status => api('/__e2e/gitee-next/' + status, 'POST', {});
const plan = async () => (await api(endpoint + '/details')).routines[0];
const pending = async () => (await api('/api/pending')).items;
const grant = (resources, expected, revision) => api(endpoint + '/connectors/gitee', 'PUT', {
  resources, expected, expectedConnectionRevision: revision,
});
const composer = page => page.locator('#chat-composer');
const selected = page => page.evaluate(id => JSON.parse(localStorage.getItem(`dailybot.draftApp.${id}`)), main.botId);
const draft = '保留我的草稿，不要发送。';
const recovery = page => page.getByRole('region', { name: '恢复 Gitee 计划' });

async function openPending(page) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await button(page, '待处理，1 件').click();
  const item = page.locator('.pending-panel .result-open');
  assert.equal(await item.count(), 1);
  assert.match(await item.innerText(), /I987/u);
  assert.match(await item.innerText(), /查看原计划/u);
  await item.click();
  await recovery(page).getByText(/上次成功核对/u).waitFor();
  assert.match(await recovery(page).innerText(), /acme\/widgets/u);
}

async function blocked(page) {
  await composer(page).fill(draft);
  const { otherId } = await state();
  await page.locator(`.bot-item[data-bot-id="${otherId}"]`).click();
  await page.waitForFunction(id => localStorage.getItem('dailybot.selected') === id, otherId);
  await fail(403);
  const paused = await tick();
  assert(paused.paused && !paused.lastTaskId);
  const items = await pending();
  assert.equal(items.length, 1);
  const before = await state();
  await button(page, '待处理，1 件').waitFor();
  await page.reload();
  await openPending(page);
  assert.deepEqual(await pending(), items);
  assert.deepEqual(await state(), before);
  await capture(page, 'blocked');
  await button(recovery(page), '检查原连接').click();
  const area = row(page, 'gitee');
  await button(area, '调整授权').waitFor();
  assert.equal(await button(area, '附到草稿').count(), 0);
  await closeSettings(page);
  assert.equal(await composer(page).inputValue(), draft);
  assert.deepEqual(await state(), before);
  await button(recovery(page), '试读原 Issue').click();
  await button(recovery(page), '确认恢复计划').waitFor();
  assert.deepEqual(await pending(), items);
  assert((await plan()).paused);
  await capture(page, 'probe');
  await button(recovery(page), '确认恢复计划').click();
  await page.getByText(/计划已恢复/u).waitFor();
  assert.equal((await plan()).paused, false);
  assert.deepEqual(await pending(), []);
  assert.equal((await state()).models.length, 0);
}

async function expired(page) {
  await fail(401);
  const paused = await tick();
  assert(paused.paused);
  await openPending(page);
  const box = recovery(page);
  await button(box, '检查原连接').click();
  const area = row(page, 'gitee');
  const key = area.locator('input[type=password]');
  await key.fill(token);
  await button(area, '验证并连接').click();
  await button(area, '调整授权').waitFor();
  await closeSettings(page);
  await button(box, '重新选择原仓库并试读').waitFor();
  await capture(page, 'reselect-phone');
  assert.deepEqual((await plan()).appSource, source);
  await api('/__e2e/issue/closed', 'POST', {});
  await button(box, '重新选择原仓库并试读').click();
  await button(box, '确认恢复计划').waitFor();
  await box.getByText(/待处理 → 已关闭/u).waitFor();
  assert.equal((await state()).models.length, 0);
  assert.equal((await plan()).issueWatchStatus.baseline, 'open');
  await capture(page, 'compare-phone');
  await api('/__e2e/next/issue', 'POST', {});
  await button(box, '确认恢复计划').click();
  await page.getByText(/计划已恢复/u).waitFor();
  const result = await plan();
  assert.equal(result.appSource.revision, 2);
  assert.deepEqual(await pending(), []);
  const task = await api('/api/tasks/' + result.lastTaskId);
  assert.deepEqual(task.routineExecution.issueChange, { number: 'I987', from: 'open', to: 'closed' });
  await page.locator(`#task-message-${result.lastTaskId}-assistant`, { hasText: '小林' }).waitFor({ state: 'attached' });
  assert.equal((await state()).models.length, 1);
  assert.equal((await plan()).issueWatchStatus.baseline, 'closed');
}

async function chat(page) {
  const input = composer(page);
  const area = row(page, 'gitee');
  async function choose() {
    await input.fill(draft + ' @gitee');
    await page.getByRole('option', { name: /acme\/widgets/u }).click();
  }
  await choose();
  await fail(403);
  await api('/__e2e/next/gitee', 'POST', {});
  await button(page, '发送消息').click();
  const timeline = page.getByRole('group', { name: '应用读取记录' }).filter({ hasText: '读取失败' });
  await timeline.waitFor();
  await input.fill(draft);
  const before = await state();
  await button(timeline, '检查连接与授权').click();
  await button(area, '调整授权').waitFor();
  await capture(page, 'repair-read');
  await closeSettings(page);
  assert.equal(await input.inputValue(), draft);
  assert.deepEqual(await state(), before);
  await choose();
  const original = await selected(page);
  const text = await input.inputValue();
  await grant(['acme/docs'], [project], 2);
  await page.reload();
  await button(page.locator('.app-source-chip'), '检查授权').click();
  await button(area, '调整授权').waitFor();
  assert.equal(await button(area, '试读 Issue').count(), 0, 'do not fall back to another repository');
  await capture(page, 'repair-draft');
  await closeSettings(page);
  assert.deepEqual(await selected(page), original);
  assert.equal(await input.inputValue(), text);
  const after = await state();
  assert.equal(after.sent, 0);
  assert.deepEqual(after.unexpected, []);
  assert.equal(after.models.length, before.models.length);
}

async function document(page, name) {
  const wecom = name === 'wecom';
  const connector = wecom ? name : 'feishu';
  const domain = name === 'lark' ? 'larksuite.com' : 'feishu.cn';
  const revision = name === 'lark' ? 2 : 1;
  const area = row(page, connector);
  const input = composer(page);
  const { docId } = await state();
  const url = wecom ? 'https://doc.weixin.qq.com/doc/doc_1' : `https://team.${domain}/docx/${docId}`;
  const resource = 'page:' + (wecom ? 'doc_1' : docId);
  const change = (resources, expected) => api(endpoint + '/connectors/' + connector, 'PUT', {
    resources, expected, expectedConnectionRevision: revision,
  });
  if (wecom) {
    await input.fill(url);
    await button(page, '连接应用').click();
    await button(area, '扫码登录').click();
    await button(page.getByRole('alertdialog'), '安装并继续').click();
    await area.getByRole('img', { name: /登录二维码/u }).waitFor({ timeout: 20000 });
    confirmFixtureScan();
    await button(area, '选择资料').waitFor({ timeout: 15000 });
    await closeSettings(page);
    await input.fill('');
  } else {
    await api('/api/connectors/feishu/install', 'POST', {
      fields: { app_id: 'cli_test', app_secret: 'feishu-secret-xyz', domain },
    });
  }
  await change([resource], []);
  const text = draft + url;
  await input.fill(text);
  await button(page, '只读引用').click();
  const before = await selected(page);
  assert.deepEqual(before, { connectorId: connector, resource, revision });
  await change([], [resource]);
  const initial = await state();
  const refused = page.waitForResponse(r => r.url().endsWith(endpoint + '/messages') && r.request().method() === 'POST');
  await button(page, '发送消息').click();
  assert.equal((await refused).status(), 409);
  const chip = page.locator('.app-source-chip');
  await button(chip, '检查授权').waitFor();
  await page.locator('.error-banner', { hasText: '草稿已保留' }).waitFor();
  await capture(page, name + '-revoked');
  await button(chip, '检查授权').click();
  await button(area, '选择资料').waitFor();
  assert.equal(await button(area, '附到草稿').count(), 0);
  assert.deepEqual(await state(), initial);
  await button(area, '选择资料').click();
  await area.locator('.connector-picker-paste input').fill(url);
  await button(area, '加入列表').click();
  await area.locator('.connector-picker label:has(input:checked)', { hasText: '周报' }).waitFor();
  await button(area, '保存').click();
  await button(area, '试读正文').click();
  await area.locator('[data-read=read]').waitFor();
  await capture(page, name + '-regranted');
  await closeSettings(page);
  await chip.getByText(/本次只读/u).waitFor();
  assert.equal(await page.locator('.error-banner').count(), 0);
  assert.deepEqual(await selected(page), before);
  assert.equal(await input.inputValue(), text);
  const after = await state();
  assert.deepEqual(after.models, initial.models);
  assert.equal(after.sent, 0);
  assert.deepEqual(after.unexpected, []);
}

await api('/api/connectors/gitee/install', 'POST', { fields: { token } });
await grant([project], [], 1);
await api(endpoint + '/routines', 'POST', {
  name: '导出进度', prompt: '检查进度', intervalMinutes: 60, appSource: source,
  issueWatch: { number: 'I987' }, requestId: 'plan', checkOnSave: true,
});
await runBrowser([
  ['blocked', 1280, 800, 'light', blocked],
  ['expired', 375, 812, 'dark', expired],
  ['chat', 375, 812, 'light', chat],
  ['feishu', 1280, 800, 'light', document],
  ['lark', 375, 812, 'dark', document],
  ['wecom', 1280, 800, 'light', document],
]);
