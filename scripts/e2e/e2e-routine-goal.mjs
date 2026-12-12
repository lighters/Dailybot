// Create and link from the reader with one click. Lose a real server response and change a goal from another session.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const browser = await chromium.launch();
const report = { synthetic: true, cases: [], errors: [] };
const button = (root, name) => root.getByRole('button', { name, exact: true });
const endpoint = `${base}/api/bots/${seed.owner}/routines`;
async function read(path) {
  const response = await fetch(base + path);
  assert.equal(response.status, 200, path);
  return response.json();
}
const plans = async () => (await read(`/api/bots/${seed.owner}/details`)).routines;
const goal = async (id = seed.goalId) => (await read('/api/goals')).goals.find(item => item.goalId === id);
const value = item => `${item.goalId}:${item.revision}`;
async function transition(page, action) {
  const expectedRevision = (await goal()).revision;
  const url = `${base}/api/goals/${seed.goalId}/actions`;
  const response = await page.request.post(url, { data: { action, expectedRevision } });
  assert.equal(response.status(), 200);
}
async function openFromPage(page) {
  await button(page, '打开' + seed.amended.title).last().click();
  await button(page.locator('.page-document'), '历史与管理').click();
  await page.getByLabel('选择版本').selectOption(seed.first.id);
  await button(page, '打开第 1 版').waitFor();
  await button(page, '按此方式定时做').click();
}
async function submit(page, action) {
  const response = page.waitForResponse(res => res.url() === endpoint && res.request().method() === 'POST');
  await action.click();
  const reply = await response;
  assert.equal(reply.status(), 201);
  return reply.json();
}

try {
  assert.equal((await read('/api/status')).mode, 'simulation');
  for (const width of [375, 1280, 1920]) {
    const viewport = { width, height: width === 375 ? 812 : 960 };
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce', colorScheme: width === 1920 ? 'dark' : 'light' });
    const page = await context.newPage();
    page.setDefaultTimeout(9_000);
    const writes = [];
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('request', req => {
      if (req.method() !== 'POST') return;
      if (req.url() === endpoint) writes.push(req.postDataJSON());
      if (req.url().includes('/api/goals/')) report.errors.push('a second goal POST is not atomic');
    });
    await page.addInitScript(id => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.selected', id);
    }, seed.owner);
    const before = await plans();
    await page.goto(base);
    await openFromPage(page);
    const form = page.locator('.details-form');
    const picker = form.getByLabel('关联目标（可选）');
    const add = button(form, '添加计划');
    const original = await goal();
    assert.equal(await picker.inputValue(), '', 'a goal is never inferred');
    const options = await picker.locator('option').allTextContents();
    assert.equal(options.length, 3, 'only two eligible active goals of the same assistant');
    assert(options.some(option => option.includes(seed.deliverable)));
    assert(options.some(option => option.includes(seed.twin.deliverable)));
    for (const other of [seed.foreign, seed.hold, seed.settled]) assert(!options.some(option => option.includes(other.title)));
    await picker.selectOption(value(seed.twin));
    await form.getByText(`每次交付 · ${seed.twin.deliverable}`).waitFor();
    await picker.selectOption(value(original));
    await form.getByText(`每次交付 · ${original.deliverable}`).waitFor();
    const name = `周会决定跟进 · ${width}`;
    await form.locator('input[maxlength="60"]').fill(name);
    await form.getByRole('checkbox', { name: /自动保存每次交付/u }).check();
    await form.getByLabel('执行计划', { exact: false }).selectOption('weekly');
    if (width === 375) {
      await transition(page, 'pause');
      await form.getByRole('alert').filter({ hasText: '目标已变化' }).waitFor();
      assert.equal(await add.isDisabled(), true);
      assert.equal(writes.length, 0);
      await transition(page, 'resume');
      await picker.selectOption(value(await goal()));
      assert.equal(await form.locator('input[maxlength="60"]').inputValue(), name);
    }
    const reviewed = await goal();
    await picker.evaluate(node => node.scrollIntoView({ block: 'center' }));
    assert(await form.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await page.screenshot({ path: join(out, `goal-choice-${width}.png`) });
    const details = `${base}/api/bots/${seed.owner}/details`;
    const outage = route => route.fulfill({ status: 503, json: { error: '模拟详情暂时不可读' } });
    if (width === 375) await page.route(details, outage);
    if (width === 1920) await page.route(`${base}/api/goals`, outage);
    let created;
    let submitting;
    if (width === 1280) {
      let originalReceipt;
      const gate = Promise.withResolvers();
      await page.route(endpoint, async route => {
        await gate.promise;
        const response = await route.fetch();
        assert.equal(response.status(), 201);
        originalReceipt = await response.json();
        await route.abort('failed');
      }, { times: 1 });
      const sent = page.waitForRequest(req => req.url() === endpoint && req.method() === 'POST');
      try {
        await add.click();
        await sent;
        // Reproduce the original race if the picker is still editable while the first POST is in flight.
        if (await picker.isEnabled()) await picker.selectOption(value(seed.twin));
        submitting = {
          selected: await picker.inputValue(),
          editable: await form.locator('input:enabled, textarea:enabled, select:enabled, button:enabled').count(),
          canReturn: await button(page, '返回详情').isEnabled(),
        };
      } finally {
        gate.resolve();
      }
      await page.getByText('还没收到添加结果', { exact: false }).waitFor();
      assert.equal((await plans()).length, before.length + 1);
      assert((await goal()).routineIds.includes(originalReceipt.id));
      await page.screenshot({ path: join(out, 'plan-retry.png') });
      created = await submit(page, button(page, '重试添加'));
      assert.equal(created.id, originalReceipt.id);
      assert.deepEqual(writes[0], writes[1]);
    } else {
      created = await submit(page, add);
    }
    assert.equal(writes.length, width === 1280 ? 2 : 1);
    assert.deepEqual(writes[0].goal, { goalId: seed.goalId, expectedRevision: reviewed.revision });
    assert.equal(created.source.taskId, seed.first.taskId);
    assert.equal(created.saveResults, true);
    assert.equal((await plans()).length, before.length + 1);
    const linked = await goal();
    assert.equal(linked.revision, reviewed.revision + 1);
    assert.deepEqual(linked.routineIds, [...(reviewed.routineIds ?? []), created.id]);
    assert.equal((await goal(seed.twin.goalId)).routineIds, undefined);
    const confirmation = page.locator('.routine-receipt');
    await confirmation.waitFor();
    const receipt = await confirmation.innerText();
    for (const text of [name, seed.goalTitle, seed.deliverable]) assert(receipt.includes(text));
    assert(!receipt.includes(seed.twin.deliverable), 'the receipt names only the goal sent with the original POST');
    if (width === 1280) assert.deepEqual(submitting, { selected: value(reviewed), editable: 0, canReturn: false });
    assert(await confirmation.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const panel = node.closest('.panel-scroll').getBoundingClientRect();
      return rect.top >= panel.top && rect.bottom <= Math.min(panel.bottom, innerHeight);
    }), 'creation receipt is in the viewport after submitting a long form');
    if (width === 375) {
      await page.getByText('模拟详情暂时不可读').waitFor();
      assert.doesNotMatch(await page.locator('.side-panel').innerText(), /还没有计划/u);
      await page.screenshot({ path: join(out, 'saved-offline.png') });
      await page.unroute(details, outage);
      await button(page, '重新加载').click();
    }
    if (width === 1920) {
      await page.unroute(`${base}/api/goals`, outage);
      await page.reload();
      await page.locator('.bot-heading').click();
    }
    const row = page.locator('button.panel-row-main').filter({ has: page.getByText(name, { exact: true }) });
    await row.getByText(`关联目标 · ${seed.goalTitle}`).waitFor();
    assert((await row.innerText()).includes(seed.deliverable));
    await row.click();
    await form.getByText(/可在「目标」中更改关联/u).waitFor();
    assert.equal(await picker.count(), 0);
    const response = page.waitForResponse(`${endpoint}/${created.id}/run`);
    await button(page, '现在运行一次').click();
    const task = await (await response).json();
    assert.deepEqual(task.goalAssignment, { goalId: linked.goalId, revision: linked.revision });
    assert.equal(task.sourceContext.taskId, seed.first.taskId);
    await button(page, '关闭面板').click();
    if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
    await page.locator('.rail-goals').click();
    await page.locator('.side-panel .result-open').filter({ hasText: seed.deliverable }).click();
    const delivery = page.locator(`.goal-run[data-task-id="${task.taskId}"] .goal-delivery-link`);
    await delivery.click();
    const reader = page.locator('.page-document');
    await reader.waitFor();
    assert.match(await reader.innerText(), /第 1 版.*模拟成果/u);
    const actual = await read(`/api/tasks/${task.taskId}`);
    assert.equal(actual.status, 'succeeded');
    assert.equal(actual.model.mode, 'simulation');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await button(page, '关闭文档').click();
    await delivery.waitFor();
    report.cases.push({ width, posts: writes.length, created: 1, reviewed: reviewed.revision, saved: linked.revision });
    await context.close();
  }
  assert.deepEqual(report.errors, []);
  console.log(JSON.stringify(report));
} finally {
  await writeFile(join(out, 'routine-goal.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
