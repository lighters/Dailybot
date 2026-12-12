import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use an isolated loopback Faux host');
mkdirSync(out, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const report = { synthetic: true, realProductHttp: true, cases: [], failures: [], errors: [], writes: [] };
const DEADLINE_MS = 15000;
const POLL_MS = 25;
const pause = ms => new Promise(accept => setTimeout(accept, ms));
async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    if (await read()) return;
    await pause(POLL_MS);
  }
  throw Error(label);
}
async function api(path, body, method = 'GET') {
  const response = await fetch(base + path, {
    method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  assert(response.ok, `${path}: HTTP${response.status}`);
  return response.json();
}
// Hold the code download, separately from the data reads below. A late arrival must not reopen a panel.
async function checkPanelEntry(page, fail) {
  const bundle = /\/assets\/BotDetails-[^/]+\.js$/u;
  const release = Promise.withResolvers();
  await page.route(bundle, async route => {
    if (fail) return route.abort();
    await release.promise;
    await route.continue();
  }, { times: 1 });
  const opener = page.locator('.bot-heading');
  await opener.focus();
  await page.keyboard.press('Enter');
  try {
    const panel = page.locator('.side-panel');
    if (fail) await panel.getByRole('alert').filter({ hasText: '无法载入面板' }).waitFor();
    else await panel.getByRole('status').filter({ hasText: '正在载入面板' }).waitFor();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached' });
    assert(await opener.evaluate(node => node === document.activeElement), 'Closing a pending panel restores focus');
    if (fail) {
      await page.reload();
      return;
    }
    await page.locator('.rail-goals').click();
    const goals = panel.locator('[aria-label="目标列表"]');
    await goals.waitFor();
    const download = page.waitForResponse(bundle);
    release.resolve();
    await (await download).finished();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert(await goals.isVisible(), 'Late assistant details must not replace goals');
  } finally {
    release.resolve();
  }
}

const cases = [1280, 1920, 375].flatMap(width =>
  ['first-pending', 'first-failure', 'stale'].map(mode => ({ width, mode })));
cases.push(...[
  'action-error', 'saved-memory-read-failure', 'AB-success', 'ABA-failure', 'library-unknown', 'library-first-failure',
  'capability-error', 'saved-memory-unknown',
  'SSE-transport',
  'adjacent-unknown',
].map(mode => ({ width: 1280, mode })));
let browser;
try {
  assert.equal((await api('/api/status')).mode, 'simulation');
  browser = await chromium.launch();
  for (const item of cases) {
    const { width, mode } = item;
    const page = await browser.newPage({ viewport: { width, height: width === 375 ? 812 : 900 }, reducedMotion: 'reduce' });
    const faults = { mode: 'pass', botId: seed.a.botId, capability: false };
    const held = [];
    let details200 = 0;
    let memoryRequests = 0;
    const check = (condition, label) => { if (!condition) report.failures.push(`${mode}-${width}:${label}`); };
    const frame = () => page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
    page.on('pageerror', error => report.errors.push(`${mode}-${width}:${error.message}`));
    page.on('request', request => {
      if (request.method() === 'PATCH' && request.url().endsWith(`/memories/${seed.a.memoryId}`)) memoryRequests++;
    });
    page.on('response', response => {
      const request = response.request();
      if (request.url().endsWith(`/bots/${seed.a.botId}/details`) && response.status() === 200) details200++;
      if (request.url().startsWith(base + '/api/') && !['GET', 'HEAD'].includes(request.method())) {
        report.writes.push({ mode, path: new URL(request.url()).pathname, status: response.status(), method: request.method() });
      }
    });
    await page.addInitScript(id => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.selected', id);
    }, seed.a.botId);
    if (mode === 'SSE-transport') {
      await page.addInitScript(() => {
        const Original = window.EventSource;
        window.EventSource = class extends Original {
          constructor(...args) {
            super(...args);
            this.addEventListener('open', () => { window.productSseOpened = true; });
          }
        };
      });
    } else await page.route(/\/api\/events(?:\?|$)/u, route => route.abort('failed'));
    await page.route(`**/api/bots/${seed.a.botId}/capabilities`, route => faults.capability
      ? route.fulfill({ status: 503, json: { error: '合成能力读取失败' } }) : route.fallback());
    await page.route(/\/api\/bots\/[^/]+\/details$/u, async route => {
      const own = new URL(route.request().url()).pathname === `/api/bots/${faults.botId}/details`;
      if (!own || faults.mode === 'pass') return route.fallback();
      if (faults.mode === 'fail') return route.fulfill({ status: 503, json: { error: '合成详情读取失败' } });
      const response = await route.fetch();
      return new Promise(accept => held.push(async fail => {
        try {
          if (fail) await route.fulfill({ status: 503, json: { error: '旧访问详情读取失败' } });
          else await route.fulfill({ response });
        } finally { accept(); }
      }));
    });
    const release = async fail => {
      faults.mode = 'pass';
      await Promise.all(held.splice(0).map(finish => finish(fail)));
    };
    const state = () => page.locator('.side-panel').evaluate(node => {
      const section = name => [...node.querySelectorAll('h3')].find(n => n.textContent === name)?.closest('section')?.textContent ?? '';
      return {
        text: node.textContent, plans: section('计划'), library: section('资料'),
        errors: [...node.querySelectorAll('.details-error')].map(n => n.textContent),
        spinner: [...node.querySelectorAll('.details-empty')].filter(n => n.textContent === '正在加载…').length,
        globals: document.querySelectorAll('.error-banner').length,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    async function openDetails(bot = seed.a) {
      await page.locator('.bot-heading').filter({ hasText: bot.botName }).waitFor();
      await page.locator('.bot-heading').click();
      await page.getByRole('heading', { name: '计划', exact: true }).waitFor();
    }
    const waitPlan = bot => until(async () => (await state()).plans.includes(bot.planName), 'actual plan snapshot');
    if (mode === 'first-pending') faults.mode = 'hold';
    if (['first-failure', 'library-first-failure', 'adjacent-unknown'].includes(mode)) faults.mode = 'fail';
    await page.goto(base);
    if (width === 1280 && mode.startsWith('first-')) await checkPanelEntry(page, mode === 'first-failure');
    await openDetails();
    const evidence = { ...item, stages: [] };
    if (mode === 'first-pending') {
      await until(() => held.length > 0, 'real pending read');
      const pending = await state();
      check(pending.spinner === 2 && !pending.plans.includes('还没有'), 'pending-is-unknown');
      evidence.stages.push(pending);
      await release(false);
      await waitPlan(seed.a);
    } else if (['first-failure', 'library-first-failure', 'adjacent-unknown'].includes(mode)) {
      await page.locator('.side-panel .details-error').waitFor();
      const failed = await state();
      check(failed.spinner === 0 && failed.plans.includes('暂时无法读取') && failed.library.includes('暂时无法读取'), 'failed-is-unavailable');
      check(!failed.plans.includes('还没有') && !failed.library.includes('还没有'), 'failure-is-not-empty');
      evidence.stages.push(failed);
      await page.screenshot({ path: join(out, `initial-failure-${width}.png`) });
      if (mode === 'library-first-failure') {
        await page.getByRole('button', { name: /^全部/u }).first().click();
        const library = await state();
        check(library.spinner === 0 && library.text.includes('暂时无法读取资料'), 'library-unknown-is-unavailable');
        check(!library.text.includes('添加第一条笔记'), 'library-unknown-not-empty');
        check(await page.getByRole('button', { name: '添加资料笔记', exact: true }).isEnabled(), 'unknown-library-add-remains');
        await page.getByRole('button', { name: '返回详情', exact: true }).click();
      }
      if (mode === 'adjacent-unknown') {
        const memoryLink = page.getByRole('button', { name: /^记忆/u });
        const computerLink = page.getByRole('button', { name: /^电脑/u });
        check((await memoryLink.textContent()).includes('暂时无法读取'), 'unknown-memory-note-not-loading');
        check((await computerLink.textContent()).includes('暂时无法读取'), 'unknown-computer-note-not-loading');
        await memoryLink.click();
        const memory = await state();
        check(memory.text.includes('暂时无法读取记忆') && !memory.text.includes('还没有记忆'), 'unknown-memory-not-empty');
        evidence.stages.push(memory);
        for (const viewWidth of [1280, 1920, 375]) {
          await page.setViewportSize({ width: viewWidth, height: viewWidth === 375 ? 812 : 900 });
          await page.screenshot({ path: join(out, `unknown-memory-${viewWidth}.png`) });
        }
        await page.getByRole('button', { name: '返回详情', exact: true }).click();
        await computerLink.click();
        check((await state()).text.includes('暂时无法读取电脑状态'), 'unknown-computer-not-loading');
        for (const viewWidth of [1280, 1920, 375]) {
          await page.setViewportSize({ width: viewWidth, height: viewWidth === 375 ? 812 : 900 });
          await page.screenshot({ path: join(out, `unknown-computer-${viewWidth}.png`) });
        }
        faults.mode = 'pass';
        await page.getByRole('button', { name: '重新加载', exact: true }).click();
        await until(async () => (await state()).errors.length === 0, 'adjacent views accepted200 recovery');
        check(!(await state()).text.includes('暂时无法读取电脑状态'), 'computer-recovers-from-accepted-data');
        await page.getByRole('button', { name: '返回详情', exact: true }).click();
        await memoryLink.click();
        check(await page.getByRole('button', { name: '添加记忆', exact: true }).isEnabled(), 'memory-controls-recover');
        check(!(await state()).text.includes('还没有记忆'), 'memory-recovered-real-record');
        await page.getByRole('button', { name: '返回详情', exact: true }).click();
        await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
      }
      faults.mode = 'pass';
      await waitPlan(seed.a);
      check((await state()).errors.length === 0, 'accepted-200-clears-own-read-error');
      evidence.stages.push(await state());
    } else {
      await waitPlan(seed.a);
      if (mode === 'stale') {
        const toggle = page.getByRole('switch', { name: new RegExp(seed.a.planName) });
        await toggle.focus();
        await toggle.evaluate(node => { window.detailsSwitch = node; });
        faults.mode = 'fail';
        await page.locator('.side-panel .details-error').waitFor();
        const failed = await state();
        check(failed.plans.includes(seed.a.planName) && failed.text.includes('上次读取') && failed.text.includes('可能未更新'), 'stale-is-explicit');
        const focused = await page.evaluate(() => document.activeElement === window.detailsSwitch && window.detailsSwitch.isConnected);
        check(focused, 'same-switch-focus');
        evidence.stages.push(failed);
        await page.screenshot({ path: join(out, `stale-failure-${width}.png`) });
        await page.locator('.panel-scroll').evaluate(node => { node.scrollTop = 0; });
        await page.screenshot({ path: join(out, `stale-failure-top-${width}.png`) });
        faults.mode = 'pass';
        const reload = page.getByRole('button', { name: '重新加载', exact: true });
        await reload.focus();
        await page.keyboard.press('Enter');
        await until(async () => (await state()).errors.length === 0, 'keyboard read recovery');
        check(await toggle.evaluate(node => node === window.detailsSwitch), 'same-switch-after-recovery');
      } else if (mode === 'action-error') {
        await page.locator('button.panel-row-main').filter({ hasText: seed.a.planName }).click();
        const current = (await api(`/api/bots/${seed.a.botId}/details`)).routines.find(r => r.id === seed.a.planId);
        await api(`/api/bots/${seed.a.botId}/routines/${seed.a.planId}`, {
          expectedRevision: current.revision, patch: { prompt: current.prompt + '（合成另一作者更新）' },
        }, 'PATCH');
        const rejected = page.waitForResponse(r => r.url().endsWith(`/routines/${seed.a.planId}`) && r.request().method() === 'PATCH');
        await page.getByRole('button', { name: '保存计划', exact: true }).click();
        check((await rejected).status() === 409, 'actual-stale-write-409');
        const actionError = await page.locator('.side-panel .details-error').textContent();
        faults.mode = 'fail';
        await until(async () => (await state()).errors.join('').includes('合成详情读取失败'), 'read error beside action error');
        faults.mode = 'pass';
        await page.getByRole('button', { name: '重新加载', exact: true }).focus();
        await page.keyboard.press('Enter');
        await until(async () => !(await state()).errors.join('').includes('合成详情读取失败'), 'own read error clears');
        check((await state()).errors.join('').includes(actionError.replace('重新加载', '')), 'action-error-remains');
      } else if (mode === 'saved-memory-read-failure' || mode === 'saved-memory-unknown') {
        const original = (await api(`/api/bots/${seed.a.botId}/details`)).memories.find(m => m.id === seed.a.memoryId);
        let actualAck;
        if (mode === 'saved-memory-unknown') {
          await page.route(`**/api/bots/${seed.a.botId}/memories/${seed.a.memoryId}`, async route => {
            const response = await route.fetch();
            actualAck = response.status();
            return route.abort('failed');
          });
        }
        await page.getByRole('button', { name: /^记忆/u }).click();
        await page.getByRole('button', { name: '编辑记忆', exact: true }).click();
        const content = `已持久修改的合成记忆-${mode}`;
        await page.getByRole('textbox', { name: '记住什么', exact: true }).fill(content);
        if (mode === 'saved-memory-read-failure') faults.mode = 'fail';
        const saved = mode === 'saved-memory-read-failure'
          ? page.waitForResponse(r => r.url().endsWith(`/memories/${seed.a.memoryId}`) && r.request().method() === 'PATCH')
          : undefined;
        await page.getByRole('button', { name: /^保存 ·/u }).click();
        if (saved) check((await saved).status() === 200, 'actual-memory-write-200');
        else await until(() => actualAck === 200, 'real PATCH persisted before the lost receipt');
        const errorNotice = saved
          ? page.locator('.side-panel .details-error')
          : page.getByRole('alert').filter({ hasText: '保存结果未确认' });
        await errorNotice.waitFor();
        const saveButton = page.getByRole('button', { name: /^保存 ·/u });
        await until(async () => await saveButton.count() === 0 || !await saveButton.isDisabled(), 'write busy settles');
        check(await page.locator('.memory-form').count() === (saved ? 0 : 1), 'form-matches-confirmed-or-unknown-write');
        const memory = (await api(`/api/bots/${seed.a.botId}/details`)).memories.find(m => m.id === seed.a.memoryId);
        check(memory.content === content && memory.revision === original.revision + 1, 'saved-memory-persistence');
        check(memoryRequests === 1, 'no-repeat-write');
        evidence.actualAck = saved ? 200 : actualAck;
      } else if (mode === 'capability-error') {
        faults.mode = 'fail';
        await page.locator('.side-panel .details-error').waitFor();
        faults.mode = 'pass';
        faults.capability = true;
        await page.getByRole('button', { name: '重新加载', exact: true }).click();
        await until(async () => (await state()).errors.join('').includes('合成能力读取失败'), 'capability GET failure');
        const before = details200;
        await until(() => details200 > before, 'subsequent details 200');
        check((await state()).errors.join('').includes('合成能力读取失败'), 'details-success-keeps-capability-error');
        check(!(await state()).errors.join('').includes('合成详情读取失败'), 'details-success-clears-only-own-error');
      } else if (mode === 'SSE-transport') {
        await until(() => page.evaluate(() => window.productSseOpened === true), 'actual SSE transport connected');
        await frame();
        const current = (await api(`/api/bots/${seed.a.botId}/details`)).routines.find(r => r.id === seed.a.planId);
        const changed = seed.a.planName + '（事件更新）';
        await api(`/api/bots/${seed.a.botId}/routines/${seed.a.planId}`, {
          expectedRevision: current.revision, patch: { name: changed },
        }, 'PATCH');
        await page.locator('button.panel-row-main').filter({ hasText: changed }).waitFor({ timeout: 5000 });
        evidence.eventRefreshWithinMs = 5000;
        evidence.connectedPollMs = 30000;
      } else if (mode === 'library-unknown') {
        faults.mode = 'fail';
        await page.locator('.side-panel .details-error').waitFor();
        await page.getByRole('button', { name: /^全部/u }).first().click();
        const library = await state();
        check(library.text.includes('上次读取') && library.text.includes('可能未更新'), 'library-stale-is-explicit');
        check(await page.getByRole('button', { name: '添加资料笔记', exact: true }).isEnabled(), 'library-add-remains');
      } else {
        faults.mode = 'hold';
        await until(() => held.length > 0, 'old A read is held');
        await page.getByRole('button', { name: '关闭面板', exact: true }).click();
        await page.locator(`.bot-item[data-bot-id="${seed.b.botId}"]`).click();
        await openDetails(seed.b);
        await waitPlan(seed.b);
        if (mode === 'ABA-failure') {
          faults.mode = 'pass';
          await page.getByRole('button', { name: '关闭面板', exact: true }).click();
          await page.locator(`.bot-item[data-bot-id="${seed.a.botId}"]`).click();
          await openDetails(seed.a);
          await waitPlan(seed.a);
        }
        const toggle = page.getByRole('switch', { name: new RegExp(mode === 'ABA-failure' ? seed.a.planName : seed.b.planName) });
        await toggle.focus();
        await toggle.evaluate(node => { window.detailsSwitch = node; });
        await release(mode === 'ABA-failure');
        await frame();
        const shown = await state();
        check(!shown.errors.join('').includes('旧访问'), 'old-error-is-isolated');
        check(shown.plans.includes(mode === 'ABA-failure' ? seed.a.planName : seed.b.planName), 'current-bot-snapshot-kept');
        check(await page.evaluate(() => document.activeElement === window.detailsSwitch), 'old-read-does-not-steal-focus');
      }
    }
    evidence.final = await state();
    check(!evidence.final.overflow, 'no-horizontal-overflow');
    await page.screenshot({ path: join(out, `${mode}-${width}.png`) });
    report.cases.push(evidence);
    await release(false);
    await page.close();
  }
  const status = await api('/api/status');
  assert.equal(status.modelRequests, 0);
  assert.equal(status.liveRequests, 0);
  report.metrics = status;
} catch (error) {
  report.errors.push(error.message);
} finally {
  await browser?.close();
  writeFileSync(join(out, 'botdetails-read-e2e.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ cases: report.cases.length, failures: report.failures, errors: report.errors }));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
