// Observe a real slow simulated task, stop only that admission, then let another finish before the cancel reaches it.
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
async function api(path, body) {
  const response = await fetch(base + path, body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : undefined);
  assert(response.ok, `${path} returned ${response.status}`);
  return response.json();
}
const start = plan => api(`/api/bots/${seed.botId}/routines/${plan.id}/run`, { requestId: `trial-${plan.id}` });
const task = id => api(`/api/tasks/${id}`);
async function finished(id) {
  const until = Date.now() + 32_000;
  while (Date.now() < until) {
    const current = await task(id);
    if (current.status === 'succeeded') return current;
    assert.match(current.status, /queued|running/u);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('The simulated run did not finish');
}
try {
  assert.equal((await api('/api/status')).mode, 'simulation');
  for (const { width, goal, target, other, outside } of seed.cases) {
    const context = await browser.newContext({
      viewport: { width, height: width === 375 ? 812 : 920 }, reducedMotion: 'reduce', colorScheme: width === 375 ? 'dark' : 'light',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(9_000);
    const posts = [];
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/cancel')) posts.push(req.url());
    });
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
    await page.locator('.rail-goals').click();
    const work = await start(target);
    const sibling = await start(other);
    const foreign = await start(outside);
    const url = `${base}/api/tasks/${work.taskId}/cancel`;
    await page.locator('.side-panel .result-open', { hasText: goal.title }).click();
    const active = page.locator('.goal-active');
    const row = active.locator(`[data-task-id="${work.taskId}"]`);
    const peer = active.locator(`[data-task-id="${sibling.taskId}"]`);
    const stop = button(row, '停止本次');
    const confirm = button(row, '确认停止');
    await stop.waitFor();
    assert.equal(await active.locator('.goal-active-row').count(), 2);
    assert.equal(await button(active, '查看记录').count(), 2);
    assert.equal(await page.locator('.goal-runs .goal-run').count(), 0, 'no duplicated rows for ongoing work');
    assert.doesNotMatch(await active.innerText(), /无关项目计划/u);
    if (width !== 1920) {
      const actions = page.locator('.goal-actions');
      const receipt = page.waitForResponse(`${base}/api/goals/${goal.goalId}/actions`);
      if (width === 375) {
        await button(actions, '暂停').click();
      } else {
        await button(actions, '结束目标').click();
        await actions.getByRole('button', { name: /确认结束/u }).click();
      }
      const next = await (await receipt).json();
      assert.equal(next.status, width === 375 ? 'paused' : 'ended');
      await stop.waitFor();
      assert.equal(posts.length, 0, 'pausing or ending never stops admitted tasks');
    }
    await stop.evaluate(node => node.scrollIntoView({ block: 'center' }));
    const before = await stop.boundingBox();
    await stop.click();
    const after = await confirm.boundingBox();
    assert.equal(after.y, before.y, 'confirmation remains on the same line');
    if (width === 375) assert(after.height >= 44);
    await button(row, '取消').click();
    assert.deepEqual(posts, []);
    if (width === 375) {
      await page.route(url, route => route.fulfill({ status: 503, json: { error: '模拟未送达' } }), { times: 1 });
      await stop.click();
      await confirm.click();
      await button(row, '重试停止').waitFor();
      assert.match((await task(work.taskId)).status, /queued|running/u);
      await button(row, '重试停止').click();
    } else {
      await stop.click();
    }
    await confirm.waitFor();
    await active.evaluate(node => node.scrollIntoView({ block: 'center' }));
    assert.equal(await active.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await page.screenshot({ path: join(out, `stop-one-run-${width}.png`) });
    const gate = Promise.withResolvers();
    if (width === 1280) {
      await page.route(url, async route => {
        await gate.promise;
        const reply = await route.fetch();
        assert.equal((await reply.json()).status, 'cancelled');
        await route.abort('failed');
      }, { times: 1 });
    }
    if (width === 1920) {
      await page.route(url, async route => {
        await finished(work.taskId);
        await route.continue();
      }, { times: 1 });
    }
    await confirm.click();
    if (width === 1280) {
      try {
        // A slow stop must lock only the selected task, including while confirming a different one.
        const checking = button(row, '正在核对…');
        assert(await checking.isDisabled());
        await button(peer, '停止本次').click();
        await button(peer, '确认停止').waitFor();
        await button(peer, '取消').click();
        assert(await checking.isDisabled());
        assert.deepEqual(posts, [url]);
      } finally {
        gate.resolve();
      }
    }
    const feedback = active.getByRole('status').filter({ hasText: width === 1920 ? '在停止前已完成' : '已停止' });
    await feedback.waitFor({ timeout: 36_000 });
    await row.waitFor({ state: 'detached' });
    const recorded = await task(work.taskId);
    assert.equal(recorded.status, width === 1920 ? 'succeeded' : 'cancelled');
    assert(!recorded.cancellationPending);
    assert.deepEqual(posts, Array(width === 375 ? 2 : 1).fill(url));
    const progress = await api(`/api/goals/${goal.goalId}/progress`);
    const latest = progress.runs.find(run => run.taskId === work.taskId);
    if (width === 1920) {
      assert.equal((await api(`/api/pages/${encodeURIComponent(latest.deliverable.id)}`)).content, recorded.response);
    } else {
      assert.equal(latest.deliverable, undefined);
      assert.equal(await peer.count(), 1);
      for (const otherTask of [sibling, foreign]) assert.match((await task(otherTask.taskId)).status, /queued|running/u);
    }
    const details = await api(`/api/bots/${seed.botId}/details`);
    assert.equal(details.routines.find(plan => plan.id === target.id).paused, width !== 1920);
    assert.equal(details.routines.find(plan => plan.id === outside.id).paused, false);
    for (const otherTask of [sibling, foreign]) await api(`/api/tasks/${otherTask.taskId}/cancel`, {});
    report.cases.push({ width, stops: posts.length, status: recorded.status });
    await context.close();
  }
  assert.deepEqual(report.errors, []);
  console.log(JSON.stringify(report));
} finally {
  await writeFile(join(out, 'goal-active.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
