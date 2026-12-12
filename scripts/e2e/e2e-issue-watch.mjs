// A real plan and scheduler. Only Gitee and the model are synthetic.
import assert from 'node:assert/strict';
import { api, base, button, capture, runBrowser } from './market-browser.mjs';

const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const endpoint = `/api/bots/${main.botId}`;
const path = endpoint + '/routines';
const state = () => api('/__e2e/state');
const tick = () => api('/__e2e/tick/' + main.botId, 'POST', {});
const plans = async () => (await api(endpoint + '/details')).routines;
const grant = (resources, expected) => api(endpoint + '/connectors/gitee', 'PUT', {
  resources, expected, expectedConnectionRevision: 1,
});
const project = 'acme/widgets';
const issue = 'https://gitee.com/acme/widgets/issues/I987';
const prompt = `请跟进 ${issue}，告诉我进度和下一步。`;
const checks = async () => (await state()).gitee.filter(url => url.includes('/issues/'));
const form = page => page.locator('.details-form');
const item = page => page.locator('button.panel-row-main:has(.routine-source)').filter({ hasText: '跟进 Issue #I987' });
const toggle = page => form(page).getByRole('checkbox', { name: /只在 Gitee Issue 状态改变时运行/u });
const number = page => form(page).getByLabel('Issue 编号或链接');
const checkStatus = page => page.getByRole('group', { name: 'Gitee 核对结果' });
const source = { connectorId: 'gitee', resource: project, revision: 1 };

async function submit(page, control, expected, method, code = 200) {
  const response = page.waitForResponse(r => r.url() === base + expected && r.request().method() === method);
  await button(page, control).click();
  const result = await response;
  assert.equal(result.status(), code, control);
  return result.json();
}

async function create(page) {
  const composer = page.locator('#chat-composer');
  await composer.fill(prompt);
  await button(page, '只读引用').click();
  await button(page, '跟进状态').click();
  const editor = form(page);
  await number(page).waitFor();
  assert.equal(await editor.getByLabel('名称').inputValue(), '跟进 Issue #I987');
  assert.equal(await editor.getByLabel('任务内容').inputValue(), prompt);
  assert.equal(await number(page).inputValue(), 'I987');
  assert(await toggle(page).isChecked());
  assert(await editor.locator('option[value=once]').evaluate(option => option.disabled));
  assert(await button(page, '更换资料').isDisabled());
  assert(await button(page, '核对并添加').isDisabled());
  await editor.getByLabel('执行计划').selectOption('interval');
  await editor.locator('input[type=number]').fill('120');
  await number(page).fill(issue.replace('widgets', 'docs'));
  assert(await button(page, '核对并添加').isDisabled());
  await editor.getByText(/请填写大写 I/u).waitFor();
  await number(page).fill(issue + '?from=share#fragment');
  await editor.getByText('acme/widgets #I987').waitFor();
  await number(page).fill('I678');
  await editor.getByText(/核对以此处的 #I678/u).waitFor();
  const usePrompt = button(editor, '改用任务里的 #I987');
  assert.equal(await usePrompt.count(), 1);
  await usePrompt.click();
  assert.equal(await number(page).inputValue(), 'I987');
  assert(await number(page).evaluate(input => document.activeElement === input));
  assert.equal(await editor.getByLabel('任务内容').inputValue(), prompt);
  assert.equal(await usePrompt.count(), 0);
  await toggle(page).uncheck();
  assert.equal(await number(page).count(), 0);
  assert(await button(page, '更换资料').isEnabled());
  await toggle(page).check();
  assert.equal(await number(page).inputValue(), 'I987');
  await number(page).scrollIntoViewIfNeeded();
  await capture(page, 'watch-plan');
  assert.deepEqual(await checks(), []);
  const checkOnSave = editor.getByRole('checkbox', { name: /添加时先核对一次/u });
  assert(await checkOnSave.isChecked());
  await checkOnSave.uncheck();
  assert(await button(page, '添加计划').isEnabled());
  await editor.getByText(/首次到点才记录状态/u).waitFor();
  await checkOnSave.check();
  await api('/__e2e/gitee-next/503', 'POST', {});
  await submit(page, '核对并添加', path, 'POST', 409);
  const warning = editor.getByRole('alert').filter({ hasText: '未添加计划' });
  await warning.waitFor();
  assert(await warning.evaluate(el => el.getBoundingClientRect().top >= el.closest('.panel-form').getBoundingClientRect().top));
  assert(await button(page, '核对并添加').evaluate(el => el.getBoundingClientRect().bottom <= window.innerHeight));
  assert.equal(await number(page).inputValue(), 'I987');
  assert.equal(await editor.getByLabel('任务内容').inputValue(), prompt);
  assert.deepEqual(await plans(), []);
  await capture(page, 'watch-failed');
  const saved = await submit(page, '核对并添加', path, 'POST', 201);
  assert.deepEqual(saved.issueWatch, { number: 'I987' });
  assert.deepEqual(saved.appSource, source);
  assert.equal(saved.issueWatchStatus.baseline, 'open');
  assert(!saved.lastTaskId);
  await page.getByText(/首次定时核对/u).waitFor();
  await checkStatus(page).getByText(/#I987 · 待处理/u).waitFor();
  await capture(page, 'watch-ready');
  const observed = await submit(page, '立即核对', path + '/' + saved.id + '/issue-watch/check', 'POST');
  assert.equal(observed.issueWatchStatus.baseline, 'open');
  assert.equal(observed.nextRunAt, saved.nextRunAt);
  await checkStatus(page).getByText(/#I987 · 待处理/u).waitFor();
  await button(page, '返回聊天').click();
  await page.locator('.side-panel').waitFor({ state: 'hidden' });
  assert.equal(await composer.inputValue(), prompt);
  const unchanged = await tick();
  assert(Date.parse(unchanged.nextRunAt) > Date.parse(observed.nextRunAt));
  assert(!unchanged.lastTaskId);
  assert.equal((await state()).models.length, 0);
  assert.deepEqual(await checks(), Array(4).fill('/repos/acme/widgets/issues/I987'));
}

async function changed(page) {
  const [saved] = await plans();
  await page.locator('.bot-heading').click();
  await page.locator('.responsibility-summary', { hasText: '下次核对' }).waitFor();
  await item(page).getByText(/状态跟进 · #I987 · 待处理/u).waitFor();
  await item(page).click();
  await api('/__e2e/issue/closed', 'POST', {});
  const preview = await submit(page, '立即核对', path + '/' + saved.id + '/issue-watch/check', 'POST');
  assert.equal(preview.issueWatchStatus.state, 'closed');
  assert.equal(preview.issueWatchStatus.baseline, 'open');
  assert.equal((await state()).models.length, 0);
  await checkStatus(page).getByText(/#I987 · 待处理 → 已关闭/u).waitFor();
  await capture(page, 'watch-change');
  await number(page).fill('I123');
  assert(await button(page, '现在运行一次').isDisabled());
  assert.equal(await checkStatus(page).count(), 0);
  await button(page, '取消').click();
  await api('/__e2e/next/issue', 'POST', {});
  const completed = await tick();
  assert(completed.lastTaskId);
  assert.equal(completed.issueWatchStatus.baseline, 'closed');
  const task = await api('/api/tasks/' + completed.lastTaskId);
  assert.deepEqual(task.routineExecution.issueChange, { number: 'I987', from: 'open', to: 'closed' });
  assert.deepEqual(task.appSource, source);
  assert.equal(task.status, 'succeeded');
  const next = await tick();
  assert.equal(next.lastTaskId, task.taskId);
  assert(Date.parse(next.nextRunAt) > Date.parse(completed.nextRunAt));
  const host = await state();
  assert.equal(host.models.length, 1);
  assert(host.models[0].evidence);
  assert.equal(host.gitee.filter(url => url.endsWith('/comments')).length, 1);
  assert.deepEqual(host.unexpected, []);
  assert.equal(host.sent, 0);
}

async function verify(page) {
  const [plan] = await plans();
  await page.locator('.routine-issue-change', { hasText: '#I987 · 待处理 → 已关闭' }).waitFor();
  await page.locator(`#task-message-${plan.lastTaskId}-assistant`, { hasText: '小林' }).waitFor();
  const proof = page.getByRole('group', { name: '应用读取记录' });
  assert.equal(await proof.getByRole('link', { name: '打开 Issue' }).getAttribute('href'), issue);
  await capture(page, 'watch-done');
  await grant([], [project]);
  const before = await checks();
  const paused = await tick();
  assert(paused.paused);
  assert.match(paused.lastError, /授权/u);
  assert.deepEqual(await checks(), before);
  assert.equal((await state()).models.length, 1);
  await page.locator('.bot-heading').click();
  await item(page).getByText(/授权/u).waitFor();
  await item(page).scrollIntoViewIfNeeded();
  await capture(page, 'watch-paused');
  await grant([project], []);
  await item(page).click();
  assert.equal(await button(page, '立即核对').count(), 0);
  // Two editors open the same revision. The old tab must not run the changed plan under a stale label.
  const other = await page.context().newPage();
  other.setDefaultTimeout(8000);
  try {
    await other.goto(base);
    await other.locator('.bot-heading').click();
    await item(other).click();
    const input = form(other).getByLabel('任务内容');
    await input.fill('本地修改的要求');
    assert(await button(other, '现在运行一次').isEnabled());
    await toggle(page).uncheck();
    const normal = await submit(page, '保存计划', path + '/' + plan.id, 'PATCH');
    assert(!normal.issueWatch && !normal.issueWatchStatus);
    assert.deepEqual(normal.appSource, source);
    await other.getByText(/计划已更新，请返回详情/u).waitFor();
    assert(await button(other, '现在运行一次').isDisabled());
    assert.equal(await input.inputValue(), '本地修改的要求');
    assert(await toggle(other).isChecked());
    await capture(other, 'watch-other-tab');
    assert.equal((await state()).models.length, 1);
  } finally {
    await other.close();
  }
}

async function deferred(page) {
  const before = await checks();
  const count = (await plans()).length;
  await page.locator('#chat-composer').fill(prompt);
  await button(page, '只读引用').click();
  await button(page, '跟进状态').click();
  const editor = form(page);
  await editor.getByLabel('名称').fill('到点再核对');
  await editor.getByLabel('执行计划').selectOption('interval');
  await editor.locator('input[type=number]').fill('120');
  await editor.getByRole('checkbox', { name: /添加时先核对一次/u }).uncheck();
  await page.route('**' + path, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const saved = await route.fetch();
    assert.equal(saved.status(), 201);
    return route.abort('connectionreset');
  }, { times: 1 });
  await button(page, '添加计划').click();
  const saved = await submit(page, '重试添加', path, 'POST', 201);
  assert(!saved.issueWatchStatus && !saved.lastTaskId);
  assert.equal((await plans()).length, count + 1);
  await checkStatus(page).getByText(/等待首次核对/u).waitFor();
  await capture(page, 'watch-deferred');
  assert.deepEqual(await checks(), before);
  const manual = await submit(page, '立即核对', path + '/' + saved.id + '/issue-watch/check', 'POST');
  assert.equal(manual.issueWatchStatus.baseline, 'closed');
  assert.equal(manual.nextRunAt, saved.nextRunAt);
  assert.equal((await state()).models.length, 1);
}

await api('/api/connectors/gitee/install', 'POST', { fields: { token: 'test-market-access' } });
await grant([project], []);
await runBrowser([
  ['create', 1280, 840, 'light', create],
  ['changed', 375, 667, 'dark', changed],
  ['verify', 1440, 900, 'light', verify],
  ['deferred', 375, 812, 'light', deferred],
]);
