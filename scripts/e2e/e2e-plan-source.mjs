// Only the network behind the connectors and the model are synthetic (see market-host.mts).
import assert from 'node:assert/strict';
import { api, base, button, capture, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const endpoint = `/api/bots/${main.botId}`;
const path = endpoint + '/routines';
const plans = async () => (await api(endpoint + '/details')).routines;
const state = () => api('/__e2e/state');
const project = 'acme/widgets';
const docs = 'acme/docs';
const source = { connectorId: 'gitee', resource: project, revision: 1 };
const grant = (resources, expected) => api(endpoint + '/connectors/gitee', 'PUT', {
  resources, expected, expectedConnectionRevision: 1,
});
const name = '导出项目跟进';
const prompt = '每周跟进未关闭的问题';
const entry = (page, label = name) => page.locator('button.panel-row-main:has(.routine-source)').filter({ hasText: label });
const form = page => page.locator('.details-form');
const readOnly = page => form(page).locator('.plan-app');
const composer = page => page.locator('#chat-composer');
async function receipt(page, method, route, status, text) {
  const wait = page.waitForResponse(r => r.url() === base + route && r.request().method() === method);
  await button(page, text).click();
  const response = await wait;
  assert.equal(response.status(), status, `${method} ${route}`);
  return response.json();
}
async function start(page) {
  await composer(page).fill(prompt + ' @widgets');
  await page.getByRole('option', { name: /acme\/widgets/u }).click();
  await button(page, '设为计划').click();
  await form(page).getByLabel('名称').waitFor();
  assert.equal(await form(page).getByLabel('名称').inputValue(), prompt);
  assert.equal(await form(page).getByLabel('任务内容').inputValue(), prompt + ' ');
  assert.equal(await form(page).getByLabel('执行计划').inputValue(), '');
  assert.equal(await form(page).locator('option[value=mail]').evaluate(option => option.disabled), true);
  assert.equal(await button(form(page), '添加计划').isDisabled(), true);
  await readOnly(page).getByText(/Gitee · acme\/widgets/u).waitFor();
}

async function creation(page) {
  await start(page);
  await button(page, '返回聊天').click();
  await page.locator('.side-panel').waitFor({ state: 'hidden' });
  assert.equal(await composer(page).inputValue(), prompt + ' ');
  await page.locator('.app-source-chip', { hasText: project }).waitFor();
  assert.equal((await plans()).length, 0);
  await button(page, '设为计划').click();
  const editor = form(page);
  await editor.getByLabel('名称').fill(name);
  await editor.getByLabel('执行计划').selectOption('weekly');
  // Avoid an actual automatic run even when CI happens to run at the weekly default.
  const hour = (new Date().getUTCHours() + 10) % 24;
  await editor.getByLabel(/执行时间/u).fill(String(hour).padStart(2, '0') + ':30');
  const days = editor.locator('.routine-weekdays label');
  const rects = await days.evaluateAll(elements => elements.map(el => el.getBoundingClientRect()));
  assert.equal(rects.length, 7);
  assert(rects.every(rect => rect.y === rects[0].y && rect.height >= 44));
  await editor.getByRole('checkbox', { name: /自动保存每次交付/u }).check();
  await readOnly(page).scrollIntoViewIfNeeded();
  await capture(page, 'plan-editor');
  const plan = await receipt(page, 'POST', path, 201, '添加计划');
  assert.deepEqual(plan.appSource, source);
  assert.equal(plan.appSourceReceipt.title, project);
  assert.equal(plan.prompt, prompt);
  await page.locator('.routine-receipt', { hasText: project }).waitFor();
  await capture(page, 'plan-created');
  assert.equal((await state()).models.length, 0);
  await button(page, '查看助手计划').click();
  await entry(page).locator('.routine-source', { hasText: project }).waitFor();
  assert.equal(await composer(page).inputValue(), prompt + ' ');
  await entry(page).click();
  const run = path + '/' + plan.id + '/run';
  await api('/__e2e/next/gitee', 'POST', {});
  const task = await receipt(page, 'POST', run, 202, '现在运行一次');
  assert.deepEqual(task.appSource, source);
  await page.locator(`#task-message-${task.taskId}-assistant`, { hasText: '#I987' }).waitFor();
  const done = await state();
  assert.equal(done.models.length, 1);
  const model = done.models[0];
  assert(model.evidence && model.name === 'gitee_list_issues');
  assert(!model.tools.some(tool => /_send_|_create_|_comment|web_search|terminal|shell/u.test(tool)));
  assert.deepEqual(done.unexpected, []);
  assert.equal(done.sent, 0);
  await capture(page, 'plan-run');
  await grant([docs], [docs, project]);
  const refused = await receipt(page, 'POST', run, 409, '现在运行一次');
  assert.match(JSON.stringify(refused), /授权/u);
  await page.locator('.side-panel [role=alert]', { hasText: '授权' }).first().waitFor();
  await readOnly(page).getByRole('alert').waitFor();
  await page.locator('.app-source-chip', { hasText: '应用授权已变化' }).waitFor();
  assert.deepEqual((await state()).models, done.models);
  assert.equal((await plans())[0].lastTaskId, task.taskId);
  await capture(page, 'plan-refused');
}

async function reselect(page) {
  const [saved] = await plans();
  await api('/api/connectors/feishu/install', 'POST', { fields: {
    app_id: 'cli_test', app_secret: 'feishu-secret-xyz', domain: 'feishu.cn',
  } });
  await api(endpoint + '/connectors/feishu', 'PUT', {
    resources: ['chat:oc_1'], expected: [], expectedConnectionRevision: 1,
  });
  await page.locator('.bot-heading').click();
  await entry(page).click();
  const scope = readOnly(page);
  await scope.getByRole('alert').waitFor();
  await button(scope, '更换资料').click();
  await button(scope, /acme\/docs/u).waitFor();
  assert.equal(await button(scope, /acme\/widgets/u).count(), 0);
  assert.equal(await button(page, '保存计划').isDisabled(), true);
  await scope.getByRole('searchbox').fill('飞书');
  await button(scope, /周会群/u).waitFor();
  await scope.getByRole('searchbox').fill('Lark');
  await scope.getByText('找不到匹配的资料。').waitFor();
  assert.equal(await scope.locator('.plan-app-list button').count(), 0);
  assert.equal(await button(page, '保存计划').isDisabled(), true);
  await scope.getByRole('searchbox').fill('ｄｏｃｓ');
  await capture(page, 'plan-phone-picker');
  await button(scope, /acme\/docs/u).click();
  assert.equal(await button(page, '现在运行一次').isDisabled(), true);
  const changed = await receipt(page, 'PATCH', path + '/' + saved.id, 200, '保存计划');
  assert.equal(changed.appSource.resource, docs);
  await entry(page).locator('.routine-source', { hasText: docs }).waitFor();
  // After revocation and a plan edit the run still names the original project, not today's selection.
  await entry(page).locator('.run-source', { hasText: project }).waitFor();
  const recent = page.locator('.panel-group').filter({ has: page.getByRole('heading', { name: '最近运行' }) });
  await recent.locator('.run-source', { hasText: project }).waitFor();
  await button(recent, /^全部 /u).click();
  await page.locator('.task-entry .run-source', { hasText: project }).waitFor();
  await button(page, '返回详情').click();
  await entry(page).click();
  await page.locator('.routine-last-run .run-source', { hasText: project }).waitFor();
  await capture(page, 'plan-phone-history');
  await button(scope, '更换资料').click();
  await button(scope, '恢复助手常规权限').click();
  assert.equal(await button(page, '现在运行一次').isDisabled(), true);
  assert.equal(await form(page).locator('option[value=mail]').evaluate(option => option.disabled), false);
  await button(page, '取消').click();
  await entry(page).locator('.routine-source', { hasText: docs }).waitFor();
  assert.equal((await plans())[0].appSource.resource, docs);
  assert.equal((await state()).models.length, 1);
}

async function result(page) {
  await grant([docs, project], [docs]);
  await page.locator('.rail-results').click();
  await button(page, '历史与管理').click();
  await button(page, '按此方式定时做').click();
  const scope = readOnly(page);
  await scope.getByText(/沿用来源成果/u).waitFor();
  assert.equal(await button(scope, '更换资料').count(), 0);
  const label = '交付后继续跟进';
  await form(page).getByLabel('名称').fill(label);
  await form(page).getByLabel('执行计划').selectOption('interval');
  await form(page).locator('input[type=number]').fill('60');
  await capture(page, 'plan-inherited');
  const inherited = await receipt(page, 'POST', path, 201, '添加计划');
  assert.equal(inherited.inheritedAppSource, true);
  assert.deepEqual(inherited.appSource, source);
  await entry(page, label).click();
  assert.equal(await button(scope, '更换资料').count(), 0);
  await button(page, '解除成果绑定，保留应用限定').click();
  await button(scope, '更换资料').waitFor();
  const detached = await receipt(page, 'PATCH', path + '/' + inherited.id, 200, '保存计划');
  assert.equal(detached.source, undefined);
  assert.equal(detached.inheritedAppSource, undefined);
  assert.deepEqual(detached.appSource, source);
  assert.equal((await state()).models.length, 1);
}

async function followUp(page) {
  const initial = (await plans()).find(item => item.name === name);
  const article = page.locator(`#task-message-${initial.lastTaskId}-assistant`);
  await article.hover();
  await button(article, '回复这条消息').click();
  await page.locator('.prior-source', { hasText: project }).waitFor();
  await composer(page).fill('继续跟进。');
  await button(page, '沿用只读').click();
  await page.locator('.app-source-chip', { hasText: project }).waitFor();
  assert.equal(await composer(page).inputValue(), '继续跟进。');
  await capture(page, 'quote-reused');
  await page.locator('.composer-quote button').click();
  await button(page, '恢复常规权限').click();
  await article.locator('.inline-page,.page-card-open').first().click();
  const proof = page.locator('.page-app-reads');
  await proof.locator('summary', { hasText: '已读取 Issue 列表' }).waitFor();
  assert.equal(await proof.getByRole('link').getAttribute('href'), 'https://gitee.com/acme/widgets');
  const input = composer(page);
  await input.fill('修改文档标题');
  await page.locator('.app-source-chip', { hasText: '改稿沿用只读' }).waitFor();
  assert.equal(await button(page, '更换').count(), 0);
  assert.equal(await button(page, '恢复常规权限').count(), 0);
  await input.fill('总结报告');
  await button(page, '沿用只读').waitFor();
  await input.fill('总结报告 @docs');
  await page.getByRole('option', { name: /acme\/docs/u }).click();
  await input.fill('修改文档标题');
  await page.locator('.prior-source[role=alert]', { hasText: project }).waitFor();
  assert.equal(await button(page, '发送消息').isDisabled(), true);
  await input.press('Enter');
  await capture(page, 'page-conflict');
  await button(page, '沿用原资料').click();
  await page.locator('.app-source-chip', { hasText: project }).waitFor();
  assert.equal((await state()).models.length, 1);
  await api('/__e2e/next/issue', 'POST', {});
  const revised = await receipt(page, 'POST', endpoint + '/messages', 202, '发送消息');
  assert.equal(revised.pageReference.action, 'revise');
  assert.deepEqual(revised.appSource, source);
  assert.equal(revised.pageReference.appSourceReceipt, undefined);
  assert.equal(revised.pageReference.appReadSteps, undefined);
}

await api('/api/connectors/gitee/install', 'POST', { fields: { token: 'test-market-access' } });
await grant([docs, project], []);
await runBrowser([
  ['creation', 1280, 900, 'light', creation],
  ['reselect', 375, 667, 'dark', reselect],
  ['result', 1920, 1080, 'light', result],
  ['followUp', 1280, 760, 'light', followUp],
]);
