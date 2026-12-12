import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
mkdirSync(out, { recursive: true });
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use an isolated loopback Faux host');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const DEADLINE_MS = 15_000;
const POLL_MS = 25;
async function until(read, label) {
  const end = Date.now() + DEADLINE_MS;
  while (Date.now() < end) {
    if (await read()) return;
    await pause(POLL_MS);
  }
  throw Error(label);
}
const api = async path => {
  const response = await fetch(base + path);
  assert(response.ok);
  return response.json();
};
const report = { synthetic: true, realProductHttp: true, cases: [], errors: [], failures: [], writesFromBrowser: 0 };
let browser;
try {
  assert.equal((await api('/api/status')).mode, 'simulation');
  const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
  browser = await chromium.launch();
  const cases = [1280, 1920, 375].flatMap(width =>
    ['goals', 'results', 'assistant'].map(panel => ({ width, panel, mode: 'background' })));
  cases.push(...[1280, 1920, 375].map(width => ({ width, panel: 'results', mode: 'results-read' })));
  cases.push(...[1280, 1920, 375].map(width => ({ width, panel: 'assistant', mode: 'local404' })));
  cases.push(...[1280, 1920, 375].flatMap(width => ['single', 'group'].map(panel => ({ width, panel, mode: 'background' }))));
  cases.push(...[1280, 1920, 375].map(width => ({ width, panel: 'goals', mode: 'reconnect' })));
  for (const item of cases) {
    const { width, panel, mode } = item;
    const page = await browser.newPage({ viewport: { width, height: width === 1920 ? 1080 : 812 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', request => {
      if (request.url().startsWith(base) && !['GET', 'HEAD'].includes(request.method())) report.writesFromBrowser++;
    });
    await page.addInitScript(id => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.selected', id);
    }, panel === 'group' ? `group:${seed.groupId}` : seed.botId);
    // Exercise a late 404 after the user has had a chance to scroll, independently of host timing.
    const detailsGate = Promise.withResolvers();
    let armed = false;
    await page.route(/\/api\/events(?:\?|$)/u, r => r.fulfill({ status: 503, json: { error: '合成断线，使用正常轮询' } }));
    await page.route(/\/api\/goals$/u, route => {
      if (!armed) return route.fallback();
      if (mode === 'reconnect') return route.abort('failed');
      return mode === 'background'
        ? route.fulfill({ status: 503, json: { error: '合成背景列表读取失败' } }) : route.fallback();
    });
    await page.route(/\/api\/deliverables\?/u, r => armed && mode === 'results-read'
      ? r.fulfill({ status: 503, json: { error: '合成成果读取失败' } }) : r.fallback());
    await page.route(new RegExp(`/api/bots/${seed.botId}/details$`), async (r) => {
      if (!armed || mode !== 'local404')
        return r.fallback();
      const response = await r.fetch({ url: base + '/api/bots/no-such-synthetic-bot/details' });
      await detailsGate.promise;
      assert.equal(response.status(), 404);
      return r.fulfill({ response });
    });
    await page.goto(base);
    if (panel === 'group') await page.locator('.group-heading').waitFor();
    else await page.locator('.bot-heading').filter({ hasText: seed.botName }).waitFor();
    if (mode !== 'background')
      armed = true;
    const hasPanel = !['single', 'group'].includes(panel);
    if (panel === 'assistant')
      await page.locator('.bot-heading').click();
    else if (hasPanel) {
      if (await page.locator('.mobile-menu').isVisible())
        await page.locator('.mobile-menu').click();
      await page.locator(panel === 'goals' ? '.rail-goals' : '.rail-results').click();
    }
    if (hasPanel)
      await page.locator('.side-panel').waitFor();
    if (mode === 'local404') await page.locator('.panel-scroll .panel-profile').waitFor();
    if (panel === 'goals') {
      await page.locator('.side-panel .result-open').filter({ hasText: seed.goalTitle }).click();
      await page.locator('.goal-page').waitFor();
    }
    if (panel === 'results') {
      await page.locator('.results-search').fill('合成');
      await page.locator('.results-search').focus();
    }
    else
      await page.locator(hasPanel ? '.side-panel [aria-label="关闭面板"]' : '#chat-composer').focus();
    const before = await page.evaluate(() => {
      window.__errorHostFocus = document.activeElement;
      const scroller = document.querySelector('.panel-scroll');
      if (scroller)
        scroller.scrollTop = Math.min(120, scroller.scrollHeight - scroller.clientHeight);
      return { scrollTop: scroller?.scrollTop ?? 0, selected: localStorage.getItem('dailybot.selected'),
        search: document.querySelector('.results-search')?.value };
    });
    const focusBefore = await page.evaluate(() => document.activeElement?.className ?? '');
    armed = true;
    if (mode === 'local404') {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      detailsGate.resolve();
    }
    if (mode === 'results-read') {
      const local = page.locator('.results-read-error');
      await local.waitFor({ state: 'visible' });
      const result = await page.locator('.results-panel[aria-label="已保存成果"]').evaluate(node => {
        const alert = node.querySelector('[role=alert]');
        const box = alert.getBoundingClientRect();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        const hit = document.elementFromPoint(x, y);
        return {
          localText: alert.textContent,
          localHit: Boolean(hit && alert.contains(hit)),
          globalCount: document.querySelectorAll('.error-banner').length,
          count: node.querySelector('h3 span').textContent,
          emptyCount: node.querySelectorAll('.results-empty').length,
          arrivalFocusKept: document.activeElement === window.__errorHostFocus,
          panelScrollTop: document.querySelector('.panel-scroll').scrollTop,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      Object.assign(result, item, { before, pageErrors: errors, screenshot: join(out, `${panel}-${width}-${mode}.png`) });
      await page.screenshot({ path: result.screenshot });
      if (!result.localHit || !result.localText.includes('合成成果读取失败') || result.globalCount !== 0
        || result.count !== '—' || result.emptyCount !== 0)
        report.failures.push(`${panel}-${width}-${mode}:local-read-fact`);
      if (!result.arrivalFocusKept || result.overflow > 0 || result.panelScrollTop !== before.scrollTop)
        report.failures.push(`${panel}-${width}-${mode}:arrival`);
      report.errors.push(...errors.map(message => `${panel}-${width}-${mode}: ${message}`));
      armed = false;
      await page.getByRole('button', { name: '刷新成果', exact: true }).click();
      await until(async () => await page.locator('.results-panel[aria-label="已保存成果"] h3 span').textContent() === '0',
        'successful empty results are confirmed');
      if (await local.count() !== 0 || await page.locator('.error-banner').count() !== 0)
        report.failures.push(`${panel}-${width}-${mode}:recovery`);
      report.cases.push(result);
      await page.close();
      continue;
    }
    const target = mode === 'local404' ? page.locator('.side-panel .details-error') : page.locator('.error-banner');
    await target.waitFor({ state: 'attached' });
    if (mode === 'local404') await page.locator('.error-banner').waitFor({ state: 'attached' });
    await until(async () => Boolean(await target.textContent()), 'error text');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const result = await page.evaluate(({ panel, mode, width }) => {
      const rect = node => {
        if (!node) return null;
        const value = node.getBoundingClientRect();
        return { x: value.x, y: value.y, width: value.width, height: value.height };
      };
      const banner = document.querySelector('.error-banner'), local = document.querySelector('.side-panel .details-error');
      const panelNode = document.querySelector('.side-panel');
      const visible = node => {
        if (!node) return false;
        const style = getComputedStyle(node);
        const box = node.getBoundingClientRect();
        return style.visibility === 'visible' && style.display !== 'none' && box.width > 0 && box.height > 0;
      };
      const retry = local?.querySelector('button');
      const box = rect(retry);
      const retryHit = box && retry.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      const b = rect(banner);
      const x = b && b.x + b.width / 2, y = b && b.y + b.height / 2;
      const hit = x !== null && y !== null && x >= 0 && x < innerWidth && y >= 0 && y < innerHeight
        ? document.elementFromPoint(x, y) : null;
      return { width, panel, mode, arrivalFocusKept: document.activeElement === window.__errorHostFocus,
        globalBannerCount: document.querySelectorAll('.error-banner').length,
        globalText: banner?.textContent ?? null, globalVisible: visible(banner), globalRect: b,
        globalInsidePanel: Boolean(banner && panelNode?.contains(banner)),
        retryHit, localVisible: visible(local), localText: local?.textContent ?? null,
        globalCenterHit: hit?.className ?? null, globalCenterHitInsideBanner: Boolean(banner && hit && banner.contains(hit)),
        panelRect: rect(panelNode), focusAfter: document.activeElement?.className ?? '',
        panelScrollTop: document.querySelector('.panel-scroll')?.scrollTop,
        visibleAlerts: [...document.querySelectorAll('[role=alert]')].filter(visible).map(n => n.textContent),
        resultsEmpty: document.querySelector('.results-empty')?.textContent ?? null,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
    }, item);
    result.before = before;
    result.focusBefore = focusBefore;
    result.playwrightGlobalVisible = await page.locator('.error-banner').isVisible();
    result.pageErrors = errors;
    result.closeLabelLines = await page.locator('.error-banner button').evaluate(button => {
      const range = document.createRange();
      range.selectNodeContents(button);
      return range.getClientRects().length;
    });
    if (result.closeLabelLines !== 1) report.failures.push(`${panel}-${width}-${mode}:wrapped-close`);
    report.errors.push(...errors.map(message => `${panel}-${width}-${mode}: ${message}`));
    const filename = `${panel}-${width}-${mode}.png`;
    result.screenshot = join(out, filename);
    await page.screenshot({ path: result.screenshot });
    if (!result.globalVisible || !result.globalCenterHitInsideBanner
      || result.globalBannerCount !== 1 || result.globalInsidePanel !== hasPanel)
      report.failures.push(`${panel}-${width}-${mode}:host`);
    if (!result.arrivalFocusKept || result.overflow > 0 || before.scrollTop !== (result.panelScrollTop ?? 0))
      report.failures.push(`${panel}-${width}-${mode}:arrival`);
    if (mode === 'local404' && (!result.localVisible || !result.localText.includes('找不到这个助手')
      || !result.retryHit || before.scrollTop === 0))
      report.failures.push(`${panel}-${width}-${mode}:local`);
    if (!hasPanel) {
      await page.locator(panel === 'group' ? '.group-heading' : '.bot-heading').click();
      const inside = await page.locator('.side-panel .error-banner').isVisible();
      const unique = await page.locator('.error-banner').count() === 1;
      await page.locator('.side-panel [aria-label="关闭面板"]').click();
      const returned = await page.locator('.conversation .error-banner').isVisible();
      result.migration = { inside, unique, returned, afterCount: await page.locator('.error-banner').count() };
      if (!inside || !unique || !returned || result.migration.afterCount !== 1) {
        report.failures.push(`${panel}-${width}:migration`);
      }
    }
    if (result.globalVisible) {
      armed = false;
      if (mode === 'reconnect') {
        await page.getByRole('button', { name: '重新连接', exact: true }).focus();
        await page.keyboard.press('Enter');
        result.reconnectKeyboard = true;
      } else await page.locator('.error-banner button').click();
      result.dismissedKeepsPanel = await page.locator('.side-panel').count() === (hasPanel ? 1 : 0);
      const after = await page.evaluate(() => ({ scrollTop: document.querySelector('.panel-scroll')?.scrollTop ?? 0,
        selected: localStorage.getItem('dailybot.selected'), search: document.querySelector('.results-search')?.value,
        bannerCount: document.querySelectorAll('.error-banner').length,
        focusInPanel: Boolean(document.activeElement?.matches('.side-panel')) }));
      result.afterDismiss = after;
      if (!result.dismissedKeepsPanel || after.bannerCount !== 0
        || after.scrollTop !== before.scrollTop || after.selected !== before.selected
        || after.search !== before.search || (hasPanel && !after.focusInPanel))
        report.failures.push(`${panel}-${width}-${mode}:dismiss`);
      if (mode === 'local404' && !await page.locator('.details-error').isVisible())
        report.failures.push(`${panel}-${width}-${mode}:local-cleared`);
      result.focusAfterDismiss = await page.evaluate(() => document.activeElement?.tagName ?? '');
      if (mode === 'local404') {
        const reloaded = page.waitForResponse(r => r.url() === base + '/api/bots/' + seed.botId + '/details' && r.ok());
        const retry = page.locator('.side-panel .details-error').getByRole('button', { name: '重新加载' });
        if (width === 375) await retry.click();
        else {
          await retry.focus();
          await page.keyboard.press('Enter');
        }
        await reloaded;
        await page.locator('.side-panel .details-error').waitFor({ state: 'detached' });
        assert(await page.evaluate(() => Boolean(document.activeElement?.closest('.side-panel'))));
      }
    }
    report.cases.push(result);
    await page.close();
  }
  report.metrics = await api('/api/status');
  assert.equal(report.metrics.modelRequests, 0);
  assert.equal(report.metrics.liveRequests, 0);
  assert.equal(report.writesFromBrowser, 0);
}
catch (e) {
  report.errors.push(e.message);
}
finally {
  if (browser)
    await browser.close();
  writeFileSync(join(out, 'error-host-e2e.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ cases: report.cases.length, errors: report.errors, failures: report.failures }));
  process.exitCode = report.errors.length || report.failures.length ? 1 : 0;
}
