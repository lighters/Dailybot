import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use an isolated loopback Faux host');
mkdirSync(out, { recursive: true });
const report = { synthetic: true, realProductHttp: true, cases: [], errors: [], failures: [], knownLayoutIssues: [] };
const api = async (path, body) => {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: ${response.status}`);
  return response.json();
};
const goal = async (id) => (await api('/api/goals')).goals.find(item => item.goalId === id);
const frames = page => page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
async function until(read, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await read())
      return;
    await new Promise(accept => setTimeout(accept, 25));
  }
  throw new Error(`Timed out: ${label}`);
}
const browser = await chromium.launch();
try {
  assert.equal((await api('/api/status')).mode, 'simulation');
  for (const item of seed.cases) {
    const { width, action, mode } = item;
    const context = await browser.newContext({ viewport: { width, height: width === 1920 ? 1080 : 812 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    const readsInFlight = new Set();
    page.on('request', request => {
      if (request.method() === 'GET' && request.url().startsWith(base) && request.resourceType() !== 'eventsource') {
        readsInFlight.add(request);
      }
    });
    page.on('requestfinished', request => readsInFlight.delete(request));
    page.on('requestfailed', request => readsInFlight.delete(request));
    await context.addInitScript(id => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.selected', id);
    }, item.botId);
    let blockReads = false;
    let releaseReads;
    let allowedReads = new Promise(accept => {
      releaseReads = accept;
    });
    const holdReads = () => {
      blockReads = true;
      allowedReads = new Promise(accept => {
        releaseReads = accept;
      });
    };
    let capturedRead;
    const readStarted = new Promise(accept => {
      capturedRead = accept;
    });
    let releaseAck;
    const allowedAck = new Promise(accept => {
      releaseAck = accept;
    });
    let savedAck;
    const ackSaved = new Promise(accept => {
      savedAck = accept;
    });
    let releaseSecond;
    const secondAllowed = new Promise(accept => {
      releaseSecond = accept;
    });
    let secondSaved;
    const secondStored = new Promise(accept => {
      secondSaved = accept;
    });
    let posts = 0;
    let receipt;
    const endpoint = `/api/goals/${item.goalId}/${['link', 'unlink'].includes(action) ? 'routines' : 'actions'}`;
    page.on('request', request => {
      if (request.method() === 'POST' && request.url() === base + endpoint)
        posts++;
    });
    try {
      await page.goto(base);
      await page.locator('#chat-composer').waitFor();
      if (await page.locator('.mobile-menu').isVisible())
        await page.locator('.mobile-menu').click();
      await page.locator('.rail-goals').click();
      await page.locator('.side-panel .result-open').filter({ hasText: item.name }).click();
      await page.locator('.goal-page .goal-plan [role=switch]').waitFor();
      const before = await goal(item.goalId);
      const readUi = () => page.locator('.goal-page').evaluate(element => ({
        status: element.querySelector('.panel-card .panel-row .panel-row-value')?.textContent,
        rows: [...element.querySelectorAll('.panel-card .panel-row')].map(row => row.textContent),
        linked: element.querySelector('[role=switch]')?.getAttribute('aria-checked'),
        actionError: [...element.querySelectorAll('[role=alert]')].map(node => node.textContent),
      }));
      const initialUi = await readUi();
      await page.route(/\/api\/goals$/u, async (route) => {
        if (!blockReads)
          return route.fallback();
        capturedRead();
        if (mode === '503')
          return route.fulfill({ status: 503, json: { error: '合成目标列表读取失败' } });
        await allowedReads;
        return route.fallback();
      });
      await page.route(base + endpoint, async (route) => {
        const response = await route.fetch();
        if (response.status() === 200)
          receipt = await response.json();
        savedAck(response.status());
        if (mode === 'next-post' && posts === 2) {
          secondSaved(response.status());
          await secondAllowed;
        }
        if (mode === 'late-ack')
          await allowedAck;
        if (mode === 'unknown')
          return route.abort('failed');
        return route.fulfill({ response });
      });
      holdReads();
      if (mode === 'reject')
        await api(`/api/goals/${item.goalId}/actions`, { action: 'pause', expectedRevision: before.revision });
      const clientObserved = mode === 'unknown'
        ? page.waitForEvent('requestfailed', request => request.url() === base + endpoint)
        : page.waitForResponse(response => response.url() === base + endpoint && response.request().method() === 'POST');
      const toggle = page.locator('.goal-page [role=switch]');
      if (['link', 'unlink'].includes(action)) {
        await toggle.focus();
        await page.keyboard.press('Space');
      }
      else
        await page.locator('.goal-actions button').filter({ hasText: action === 'resume' ? '继续' : '暂停' }).click();
      const ackStatus = await ackSaved;
      if (mode !== 'late-ack') {
        const observed = await clientObserved;
        if (mode !== 'unknown')
          await observed.finished();
      }
      await readStarted;
      if (mode === 'arming') {
        const end = page.locator('.goal-actions button').filter({ hasText: '结束目标' });
        await end.click();
        const confirm = page.locator('.goal-actions button').filter({ hasText: '确认结束' });
        assert.equal(await confirm.count(), 1, 'new end intent is armed without another POST');
        const oldRead = page.waitForResponse(response => response.url() === base + '/api/goals');
        releaseReads();
        await (await oldRead).finished();
        await until(() => readsInFlight.size === 0, 'all released reads finish');
        await frames(page);
        const armed = await confirm.count();
        const focused = await page.evaluate(() => document.activeElement?.textContent ?? '');
        report.cases.push({ name: `${width}-${action}-${mode}`, ackStatus, posts, armedAfterOldRead: armed, focused });
        if (armed !== 1 || !focused.includes('确认结束') || posts !== 1)
          report.failures.push('old-read-clears-new-arming');
        continue;
      }
      if (mode === 'next-post') {
        const secondResponse = page.waitForResponse(response => response.url() === base + endpoint
          && response.request().method() === 'POST');
        if (action === 'link')
          await page.keyboard.press('Space');
        else
          await page.locator('.goal-actions button').filter({ hasText: '继续' }).click();
        assert.equal(await secondStored, 200, 'next operation starts while the previous GET is held');
        const busyBeforeRead = await page.locator('.goal-actions button').evaluateAll(buttons => buttons.every(button => button.disabled));
        const oldRead = page.waitForResponse(response => response.url() === base + '/api/goals');
        releaseReads();
        await (await oldRead).finished();
        await until(() => readsInFlight.size === 0, 'all released reads finish');
        await frames(page);
        const busyAfterRead = await page.locator('.goal-actions button').evaluateAll(buttons => buttons.every(button => button.disabled));
        if (action === 'link') {
          await toggle.focus();
          await page.keyboard.press('Space');
          await frames(page);
        }
        report.cases.push({ name: `${width}-${action}-${mode}`, posts, busyBeforeRead, busyAfterRead });
        if (!busyBeforeRead || !busyAfterRead || posts !== 2)
          report.failures.push(`${action}:old-read-unlocks-next-post`);
        releaseSecond();
        await (await secondResponse).finished();
        continue;
      }
      if (mode === 'late-ack') {
        blockReads = false;
        releaseReads();
        const completed = await api(`/api/goals/${item.goalId}/actions`, { action: 'complete', expectedRevision: receipt.revision });
        await until(async () => (await readUi()).rows[0]?.includes('已完成'), 'newer Goal revision is shown');
        holdReads();
        releaseAck();
        await (await clientObserved).finished();
        receipt = completed;
      }
      await frames(page);
      const durable = await goal(item.goalId);
      const ui = await readUi();
      const expectedStatus = mode === 'late-ack' ? '已完成' : durable.status === 'paused' ? '已暂停' : '进行中';
      const acknowledged = !['reject', 'unknown'].includes(mode);
      const uiMatches = ui.rows[0]?.includes(expectedStatus)
        && ui.linked === String(durable.routineIds?.includes(item.routineId) ?? false);
      const result = { name: `${width}-${action}-${mode}`, ackStatus, posts, initialRevision: before.revision,
        durableRevision: durable.revision, durableStatus: durable.status, initialUi, ui, uiMatches, acknowledged,
        overflow: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        focusedRole: await page.evaluate(() => document.activeElement?.getAttribute('role') ?? '') };
      if (posts !== 1 || result.overflow > 0 || (acknowledged && (!uiMatches || ui.actionError.length))) {
        report.failures.push(result.name);
      }
      if (!acknowledged && (ui.rows[0] !== initialUi.rows[0] || ui.linked !== initialUi.linked)) {
        report.failures.push(`${result.name}:false-projection`);
      }
      if (mode === 'reject' && ackStatus !== 409)
        report.failures.push(`${result.name}:expected-real-409`);
      if (mode === 'unknown' && ackStatus !== 200)
        report.failures.push(`${result.name}:expected-saved-200`);
      if (mode === '503') {
        const banner = page.locator('.error-banner');
        const readError = await banner.textContent();
        result.readErrorVisible = await banner.isVisible();
        if (!readError?.includes('合成目标列表读取失败'))
          report.failures.push(`${result.name}:read-error`);
        if (width === 375 && !result.readErrorVisible) {
          const layout = await banner.evaluate(element => {
            const rect = node => {
              const value = node.getBoundingClientRect();
              return { x: value.x, y: value.y, width: value.width, height: value.height };
            };
            const ancestors = [];
            for (let node = element; node && ancestors.length < 6; node = node.parentElement) {
              const style = getComputedStyle(node);
              ancestors.push({ tag: node.tagName, className: node.className,
                display: style.display, visibility: style.visibility, rect: rect(node) });
            }
            const panel = document.querySelector('.side-panel');
            return { ancestors, panel: panel && rect(panel), viewport: { width: innerWidth, height: innerHeight } };
          });
          const finding = { name: result.name, status: 'existing_ui_issue', visible: false, layout,
            note: 'DOM read error is not a visible phone error; excluded from receipt-state logic acceptance only.' };
          report.knownLayoutIssues.push(finding);
          if (action === 'pause') {
            writeFileSync(`${out}/goal-mobile-global-read-error.json`, JSON.stringify(finding, null, 2));
            await page.screenshot({ path: `${out}/goal-mobile-global-read-error.png` });
          }
        }
      }
      if (action === 'link' && mode === 'pending' && result.focusedRole !== 'switch') {
        report.failures.push(`${result.name}:keyboard-focus`);
      }
      if (action === 'pause' && mode === 'pending') {
        await page.locator('.goal-page').evaluate(element => element.scrollIntoView({ block: 'start' }));
        await page.screenshot({ path: `${out}/goal-receipt-${width}.png` });
      }
      report.cases.push(result);
      releaseAck();
      releaseReads();
      await page.unrouteAll({ behavior: 'wait' });
      if (!acknowledged) {
        await page.locator('.goal-page [role=alert]').first().waitFor();
        result.businessErrorAfterRead = await page.locator('.goal-page [role=alert]').first().innerText();
        await page.reload();
        await page.locator('#chat-composer').waitFor();
        assert.equal(posts, 1, 'an unknown acknowledgement never triggers another POST');
      }
      assert.equal((await api(`/api/bots/${item.botId}/chat`)).tasks.length, 0);
    }
    finally {
      releaseAck();
      releaseReads();
      releaseSecond();
      await context.close();
    }
  }
  const metrics = await api('/api/status');
  report.modelRequests = metrics.modelRequests;
  report.liveRequests = metrics.liveRequests;
  assert.equal(metrics.modelRequests, 0, 'Goal actions do not admit model tasks');
  assert.equal(metrics.liveRequests, 0);
}
catch (error) {
  report.errors.push(error instanceof Error ? error.message : String(error));
}
finally {
  await browser.close();
  writeFileSync(`${out}/goal-receipts-e2e.json`, JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ cases: report.cases.length, failures: report.failures, errors: report.errors }));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
