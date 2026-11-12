import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
mkdirSync(out, { recursive: true });
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use an isolated loopback Faux host');
const DEADLINE_MS = 15_000;
const POLL_MS = 25;
const pause = ms => new Promise(accept => setTimeout(accept, ms));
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
const report = { synthetic: true, realProductHttp: true, cases: [], failures: [], errors: [], browserWrites: 0 };
const cases = [1280, 1920, 375].flatMap(width =>
  ['first-pending', 'first-failure', 'same-failure', 'new-filter', 'ready-empty', 'recovery-domain'].map(mode => ({ width, mode })));
cases.push(...['late-success', 'late-failure', 'partial-failure', 'new-from', 'new-to', 'first-network']
  .map(mode => ({ width: 1280, mode })));
let browser;
try {
  const status = await api('/api/status');
  assert.equal(status.mode, 'simulation');
  const initialRequests = status.modelRequests;
  const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
  browser = await chromium.launch();
  for (const item of cases) {
    const { width, mode } = item;
    const page = await browser.newPage({ viewport: { width, height: width === 1920 ? 1080 : 812 }, reducedMotion: 'reduce' });
    page.on('pageerror', e => report.errors.push(`${mode}-${width}: ${e.message}`));
    page.on('request', r => {
      if (r.url().startsWith(base) && !['GET', 'HEAD'].includes(r.method())) report.browserWrites++;
    });
    await page.addInitScript(botId => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.selected', botId);
    }, seed.a);
    let reading = 'pass';
    let backgroundFailure = false;
    let seen = 0;
    const held = [];
    await page.route(/\/api\/events(?:\?|$)/u, r => r.fulfill({ status: 503, json: { error: '合成断线，使用正常轮询' } }));
    await page.route(/\/api\/goals$/u, r => backgroundFailure
      ? r.fulfill({ status: 503, json: { error: '独立背景目标读取失败' } }) : r.fallback());
    await page.route(/\/api\/deliverables\?/u, async route => {
      seen++;
      const params = new URL(route.request().url()).searchParams;
      if (reading === 'offline') return route.abort('failed');
      if (reading === 'fail' || (reading === 'partial' && params.get('selection') === 'candidate')) {
        return route.fulfill({ status: 503, json: { error: '合成成果读取失败' } });
      }
      if (reading === 'hold' || reading === 'partial' || (reading === 'old-query' && params.get('q') === 'Alpha')) {
        const response = await route.fetch();
        return new Promise(accept => held.push(async (fail = false) => {
          if (fail) await route.fulfill({ status: 503, json: { error: '旧条件成果读取失败' } });
          else await route.fulfill({ response });
          accept();
        }));
      }
      return route.fallback();
    });
    const check = (condition, label) => {
      if (!condition) report.failures.push(`${mode}-${width}:${label}`);
    };
    const frame = () => page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
    const snapshot = () => page.locator('.results-panel[aria-label="已保存成果"]').evaluate(node => ({
      text: node.textContent,
      count: node.querySelector('h3 span')?.textContent,
      titles: [...node.querySelectorAll('.result-entry strong')].map(n => n.textContent),
      localAlert: node.querySelector('[role=alert]')?.textContent ?? '',
      localStatus: node.querySelector('[role=status]')?.textContent ?? '',
      empty: [...node.querySelectorAll('.results-empty')].map(n => n.textContent),
      globals: document.querySelectorAll('.error-banner').length,
      refreshCount: [...node.querySelectorAll('button')].filter(n => n.textContent === '刷新成果').length,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    const unknown = (value, label) => {
      check(value.count === '—', `${label}-unknown-count`);
      check(value.empty.length === 0, `${label}-no-false-empty`);
      check(value.titles.length === 0, `${label}-no-old-rows`);
    };
    const region = '.results-panel[aria-label="已保存成果"]';
    const waitFailure = () => until(async () => Boolean(await page.locator(`${region} [role=alert], .error-banner`).count()),
      'failure is presented');
    const waitSaved = count => until(async () => await page.locator(`${region} h3 span`).textContent() === String(count)
      && await page.locator(`${region} > .result-entry`).count() === count, 'saved snapshot is presented');
    if (mode === 'first-network') reading = 'offline';
    if (mode === 'first-pending') reading = 'hold';
    if (mode === 'first-failure' || mode === 'recovery-domain') reading = 'fail';
    await page.goto(base);
    await page.locator('.bot-heading').filter({ hasText: seed.botName }).waitFor();
    if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
    await page.locator('.rail-results').click();
    await page.locator('.results-panel[aria-label="已保存成果"]').waitFor();
    const evidence = { width, mode, stages: [], stageScreenshots: [] };
    const capture = async stage => {
      const path = join(out, `${mode}-${width}-${stage}.png`);
      await page.screenshot({ path });
      evidence.stageScreenshots.push(path);
    };
    if (mode === 'first-pending') {
      await until(() => held.length === 2, 'both real reads are held');
      const value = await snapshot();
      unknown(value, 'pending');
      check(value.localStatus.includes('正在读取成果'), 'loading-message');
      evidence.stages.push(value);
      await capture('pending');
      reading = 'pass';
      await Promise.all(held.splice(0).map(release => release()));
      await waitSaved(2);
    } else if (mode === 'first-failure' || mode === 'recovery-domain' || mode === 'first-network') {
      await waitFailure();
      const value = await snapshot();
      unknown(value, 'failure');
      check(value.localAlert.includes(mode === 'first-network' ? '连接不到 Dailybot' : '合成成果读取失败'), 'local-error');
      check(!value.localAlert.includes('Failed to fetch'), 'readable-connection-error');
      check(value.globals === 0, 'no-global-duplicate');
      evidence.stages.push(value);
      await capture('unavailable');
      if (mode === 'recovery-domain') {
        backgroundFailure = true;
        await page.locator('.error-banner').waitFor();
        check((await page.locator('.error-banner').textContent()).includes('独立背景目标读取失败'), 'independent-global-error');
      }
      reading = 'pass';
      await page.getByRole('button', { name: '刷新成果', exact: true }).click();
      await waitSaved(2);
      const recovered = await snapshot();
      check(recovered.localAlert === '', 'read-error-cleared');
      check(recovered.globals === (mode === 'recovery-domain' ? 1 : 0), 'recovery-only-clears-own-domain');
      evidence.stages.push(recovered);
    } else {
      await waitSaved(2);
      if (mode === 'same-failure') {
        reading = 'fail';
        await page.getByRole('button', { name: '刷新成果', exact: true }).click();
        await waitFailure();
        const value = await snapshot();
        check(value.count === '2' && value.titles.length === 3, 'complete-snapshot-kept');
        check(value.text.includes('上次结果') && value.text.includes('可能未更新'), 'stale-is-explicit');
        check(value.localAlert.includes('合成成果读取失败') && value.globals === 0, 'local-only');
        evidence.stages.push(value);
      } else if (['new-filter', 'new-from', 'new-to'].includes(mode)) {
        reading = 'hold';
        await page.locator('.results-filter-disclosure > summary').click();
        if (mode === 'new-filter') await page.locator('.results-filters select').selectOption(seed.b);
        else await page.locator('.results-filters input[type=date]').nth(mode === 'new-from' ? 0 : 1)
          .fill(mode === 'new-from' ? '2099-01-01' : '2000-01-01');
        await until(() => held.length === 2, 'new bot filter is held');
        const pending = await snapshot();
        unknown(pending, 'new-filter-pending');
        evidence.stages.push(pending);
        await capture('new-condition-pending');
        reading = 'fail';
        await Promise.all(held.splice(0).map(release => release(true)));
        await waitFailure();
        const failed = await snapshot();
        unknown(failed, 'new-filter-failed');
        check(failed.localAlert !== '' && failed.globals === 0, 'new-filter-local-only');
        evidence.stages.push(failed);
        await capture('new-condition-unavailable');
        reading = 'pass';
        await page.getByRole('button', { name: '刷新成果', exact: true }).click();
        await waitSaved(mode === 'new-filter' ? 1 : 0);
        check((await snapshot()).titles.join('|') === (mode === 'new-filter' ? 'Beta 已保存报告' : ''), 'current-condition-only');
      } else if (mode === 'ready-empty') {
        await page.locator('.results-search').fill('不存在的合成名称');
        await until(async () => (await snapshot()).empty.some(text => text.includes('没有匹配的已保存成果')), 'successful empty');
        const value = await snapshot();
        check(value.count === '0' && value.localAlert === '', 'confirmed-empty-count');
        evidence.stages.push(value);
      } else if (mode === 'partial-failure') {
        reading = 'partial';
        await page.getByRole('button', { name: '刷新成果', exact: true }).click();
        await until(() => held.length === 1, 'one batch half is held');
        await waitFailure();
        const failed = await snapshot();
        check(failed.count === '2' && failed.titles.length === 3, 'failed-batch-keeps-full-snapshot');
        check(failed.localAlert !== '' && failed.globals === 0, 'partial-local-only');
        reading = 'pass';
        await Promise.all(held.splice(0).map(release => release()));
        await frame();
        check((await snapshot()).localAlert !== '', 'late-half-does-not-accept-partial-batch');
        evidence.stages.push(await snapshot());
      } else {
        reading = 'old-query';
        await page.locator('.results-search').fill('Alpha');
        await until(() => held.length === 2, 'old query is held');
        unknown(await snapshot(), 'new-query-pending');
        await page.locator('.results-search').fill('Beta');
        await waitSaved(1);
        check((await snapshot()).titles.join('|') === 'Beta 已保存报告', 'new-query-ready');
        reading = 'pass';
        await Promise.all(held.splice(0).map(release => release(mode === 'late-failure')));
        await frame();
        const value = await snapshot();
        check(value.titles.join('|') === 'Beta 已保存报告' && value.count === '1', 'late-query-does-not-rollback');
        check(value.localAlert === '' && value.globals === 0, 'late-query-error-does-not-contaminate');
        evidence.stages.push(value);
      }
    }
    await frame();
    evidence.final = await snapshot();
    evidence.requests = seen;
    check(evidence.final.refreshCount === 1 && evidence.final.overflow === 0, 'single-refresh-no-overflow');
    evidence.screenshot = join(out, `${mode}-${width}.png`);
    await page.screenshot({ path: evidence.screenshot });
    report.cases.push(evidence);
    await page.close();
  }
  const finalStatus = await api('/api/status');
  assert.equal(finalStatus.modelRequests, initialRequests);
  assert.equal(finalStatus.liveRequests, 0);
  assert.equal(report.browserWrites, 0);
} catch (e) {
  report.errors.push(e.message);
} finally {
  await browser?.close();
  writeFileSync(join(out, 'results-read-e2e.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ cases: report.cases.length, failures: report.failures, errors: report.errors }));
  process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
}
