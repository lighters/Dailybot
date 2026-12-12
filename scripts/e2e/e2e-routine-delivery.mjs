// A real form, a linked goal, a manual Faux execution and the original result, with no manually seeded plan runs.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const browser = await chromium.launch();
const report = { synthetic: true, runs: [], errors: [] };
const read = async path => {
  const response = await fetch(base + path);
  assert.equal(response.status, 200, path);
  return response.json();
};
const button = (root, name) => root.getByRole('button', { name, exact: true });
const plans = `/api/bots/${seed.owner}/routines`;
const progress = () => read(`/api/goals/${seed.goalId}/progress`);
async function receipt(page, method, path, status, action) {
  const response = page.waitForResponse(r => r.request().method() === method && r.url() === base + path);
  await action.click();
  const result = await response;
  assert.equal(result.status(), status, path);
  return result.json();
}
async function rail(page, selector) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator(selector).click();
}
async function run(page, id, save) {
  const task = await receipt(page, 'POST', `${plans}/${id}/run`, 202, button(page, '现在运行一次'));
  assert.equal(Boolean(task.routineExecution.saveResults), save);
  assert.equal(task.goalAssignment.goalId, seed.goalId);
  assert.equal(task.sourceContext.taskId, seed.first.taskId);
  assert.equal(task.sourceContext.response, seed.first.page.content, 'the selected document body, not the short chat receipt');
  const stop = Date.now() + 15_000;
  while (Date.now() < stop) {
    const actual = await read(`/api/tasks/${task.taskId}`);
    if (!['queued', 'running'].includes(actual.status)) {
      assert.equal(actual.status, 'succeeded');
      assert.equal(actual.model?.mode, 'simulation');
      const result = (await progress()).runs.find(item => item.taskId === actual.taskId);
      assert.equal(Boolean(result.deliverable), save);
      report.runs.push({ width: page.viewportSize().width, save, status: actual.status, delivered: Boolean(result.deliverable) });
      return { actual, result };
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('The Faux run did not complete');
}

try {
  assert.equal((await read('/api/status')).mode, 'simulation');
  for (const width of [1280, 375, 1920]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 375 ? 812 : 960 }, colorScheme: width === 1920 ? 'dark' : 'light', reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.addInitScript(id => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.selected', id);
    }, seed.owner);
    await page.goto(base);
    await button(page, '打开' + seed.amended.title).last().click();
    await button(page.locator('.page-document'), '历史与管理').click();
    await page.getByLabel('选择版本').selectOption(seed.first.id);
    await button(page, '打开第 1 版').waitFor();
    await button(page, '按此方式定时做').click();
    const form = page.locator('.details-form');
    const name = `项目周会 · ${width}`;
    await form.locator('input[maxlength="60"]').fill(name);
    if (width === 1920) await form.getByLabel('任务内容').fill('请整理本周验收进度与负责人。');
    await form.getByLabel('执行计划', { exact: false }).selectOption('interval');
    await form.locator('input[type=number]').fill('60');
    const choice = form.getByRole('checkbox', { name: /自动保存每次交付/u });
    assert.equal(await choice.isChecked(), false);
    await choice.check();
    await form.getByText('每次单独保存一份。', { exact: false }).waitFor();
    await choice.evaluate(input => input.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: join(out, `save-option-${width}.png`) });
    const created = await receipt(page, 'POST', plans, 201, button(form, '添加计划'));
    assert.equal(created.saveResults, true);
    const row = page.locator('button.panel-row-main').filter({ has: page.getByText(name, { exact: true }) });
    await row.getByText(/自动保存成果/u).waitFor();
    await button(page, '关闭面板').click();
    await rail(page, '.rail-goals');
    await page.locator('.side-panel .result-open').filter({ hasText: seed.deliverable }).click();
    const link = page.locator('.goal-plan').filter({ hasText: name }).getByRole('switch');
    await receipt(page, 'POST', `/api/goals/${seed.goalId}/routines`, 200, link);
    await page.reload();
    await page.locator('.bot-heading').click();
    await row.click();
    assert.equal(await choice.isChecked(), true);
    const { actual, result } = await run(page, created.id, true);
    const document = await read(`/api/pages/${encodeURIComponent(result.deliverable.id)}`);
    assert.equal(document.deliverable.savedByRoutine, true);
    assert.equal(document.deliverable.rootId, result.deliverable.id);
    assert.equal(document.content, actual.response);
    const planPath = `${plans}/${created.id}`;
    const patchRequest = () => page.waitForRequest(r => r.method() === 'PATCH' && r.url() === base + planPath);
    const materials = form.getByRole('radio', { name: '每次读取这个助手的最新资料' });
    if (width === 1920) {
      // Recall the source on another client after the editor opened. An unchanged binding must survive.
      const chat = await read(`/api/bots/${seed.owner}/chat`);
      const original = chat.messages.find(message => message.role === 'user' && message.taskId === seed.first.taskId);
      assert(original);
      const recalled = await page.request.post(`${base}/api/bots/${seed.owner}/messages/${original.id}/recall`, { data: {} });
      assert.equal(recalled.status(), 200);
      assert((await recalled.json()).message.recalledAt);
      await materials.check();
      await form.getByRole('radio', { name: '固定当时的资料快照' }).check();
    }
    await choice.uncheck();
    const changing = patchRequest();
    const off = await receipt(page, 'PATCH', planPath, 200, button(form, '保存计划'));
    assert.equal(Object.hasOwn((await changing).postDataJSON().patch, 'source'), false);
    assert.deepEqual(off.source, created.source);
    assert.equal(Boolean(off.saveResults), false);
    assert.equal(off.nextRunAt, created.nextRunAt, 'changing automatic saving must not postpone the next run');
    await row.click();
    assert.equal(await choice.isChecked(), false);
    const next = await run(page, created.id, false);
    if (width === 1920) {
      assert.equal(next.actual.sourceContext.prompt, '', 'a retained binding must not restore the recalled request');
      await materials.check();
      const rejected = await receipt(page, 'PATCH', planPath, 409, button(form, '保存计划'));
      assert.match(rejected.error, /请求已撤回/u);
      await button(form, '解除绑定，改为按当时的聊天执行').click();
      const releasing = patchRequest();
      const released = await receipt(page, 'PATCH', planPath, 200, button(form, '保存计划'));
      assert.equal((await releasing).postDataJSON().patch.source, null);
      assert.equal(released.source, undefined);
      const { routines } = await read(`/api/bots/${seed.owner}/details`);
      const stored = routines.find(plan => plan.id === created.id);
      assert.equal(stored.source, undefined);
      assert.equal(Boolean(stored.saveResults), false);
      report.recalledSource = true;
    }
    await button(page, '关闭面板').click();
    await rail(page, '.rail-results');
    const saved = page.locator('.results-panel > .result-entry').filter({ hasText: '计划自动保存' });
    await saved.first().waitFor();
    assert.equal(await saved.count(), report.runs.length / 2);
    await saved.first().evaluate(row => row.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: join(out, `saved-replies-${width}.png`) });
    if (width === 1920) {
      await button(saved.first(), '历史与管理').click();
      const history = page.getByRole('region', { name: '历史与管理' });
      await history.getByText(/计划自动保存/u).waitFor();
      const path = `/api/tasks/${actual.taskId}/deliverable`;
      await receipt(page, 'POST', path, 200, button(history, '取消保存'));
      await history.getByText(/已取消保存/u).waitFor();
      assert.equal((await progress()).runs.find(run => run.taskId === actual.taskId).deliverable, undefined);
      await receipt(page, 'POST', path, 200, button(history, '保存为成果'));
      await button(history, '取消保存').waitFor();
      assert.doesNotMatch(await history.innerText(), /计划自动保存/u);
      assert.equal((await progress()).runs.find(run => run.taskId === actual.taskId).deliverable.id, result.deliverable.id);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await context.close();
  }
  assert.deepEqual(report.errors, []);
} finally {
  await writeFile(join(out, 'routine-delivery.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
