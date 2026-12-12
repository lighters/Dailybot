// A private plan without a goal. The latest edit and the previous week have different baselines.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const report = { synthetic: true, cases: [], errors: [], writes: [] };
const button = (root, name) => root.getByRole('button', { name, exact: true });
const pageUrl = item => `${base}/api/pages/${encodeURIComponent(item.id)}`;
const detailUrl = item => `${base}/api/deliverables/${encodeURIComponent(item.id)}`;
const browser = await chromium.launch();

async function saveElsewhere(item, saved) {
  const reply = await fetch(`${base}/api/tasks/${item.taskId}/deliverable`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ saved }),
  });
  assert.equal(reply.status, 200);
  assert.equal((await reply.json()).deliverable.excluded, !saved);
}

// The host has periods 1, 2 and 3. A disconnected reader sees period 1 as the predecessor until it checks again.
async function missedEvents() {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.route('**/api/events*', route => route.abort());
  await saveElsewhere(seed.second, false);
  try {
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    const { deliverables } = await (await fetch(`${base}/api/deliverables?selection=saved`)).json();
    const index = deliverables.findIndex(d => d.id === seed.last.id);
    assert(index >= 0);
    await page.locator('.rail-results').click();
    const rows = page.getByRole('region', { name: '已保存成果' }).locator(':scope > .result-entry');
    try {
      await button(rows.nth(index), '历史与管理').click();
    } catch (error) {
      console.log({ count: await rows.count(), index, errors: report.errors });
      await page.screenshot({ path: join(out, 'history-offline-failed.png') });
      throw error;
    }
    const panel = page.getByRole('region', { name: '历史与管理' });
    await button(panel, '对比上期').waitFor();
    assert.equal(await panel.getByLabel('选择版本').inputValue(), seed.last.id);
    assert.equal((await (await fetch(detailUrl(seed.last))).json()).period.previous.id, seed.revised.id);
    await saveElsewhere(seed.second, true);
    await button(panel, '对比上期').click();
    const prior = panel.locator('.goal-compare-source').first();
    assert.match(await prior.innerText(), /上期.*11\/9 .*第 1 版/u);
    await button(panel, '收起对比').click();
    await page.route(pageUrl(seed.second), r => r.fulfill({ status: 503, json: { error: '模拟断开' } }), { times: 1 });
    await button(panel, '对比上期').click();
    await button(panel, '重试对比').waitFor();
    await saveElsewhere(seed.second, false);
    await button(panel, '重试对比').click();
    assert.match(await prior.innerText(), /上期.*11\/2 .*第 2 版/u);
    assert.equal(await panel.getByLabel('选择版本').inputValue(), seed.last.id);
    report.missedEvents = true;
  } finally {
    await page.close();
    await saveElsewhere(seed.second, true);
  }
}

async function switchDuringLookup(page, panel) {
  const gate = Promise.withResolvers();
  await page.route(detailUrl(seed.update), async route => {
    const response = await route.fetch();
    await gate.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  const requested = page.waitForRequest(detailUrl(seed.update));
  const stale = page.waitForResponse(detailUrl(seed.update));
  try {
    await button(panel, '对比上期').click();
    await requested;
    await panel.getByLabel('选择版本').selectOption(seed.current.id);
    await button(panel, '打开第 1 版').waitFor();
  } finally {
    gate.resolve();
  }
  await (await stale).finished();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await panel.getByLabel('选择版本').inputValue(), seed.current.id);
  assert.equal(await panel.locator('.goal-comparison').count(), 0);
}

async function history(page) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator('.rail-results').click();
  const entry = page.locator('.result-entry').filter({ hasText: seed.update.title });
  await button(entry, '历史与管理').click();
  const panel = page.locator('.task-panel').filter({ has: page.locator('#result-history-title') });
  await panel.getByRole('region', { name: '版本文字变化' }).waitFor();
  return panel;
}

try {
  const response = await fetch(detailUrl(seed.update));
  assert.equal(response.status, 200);
  const { period } = await response.json();
  assert.equal(period.previous.id, seed.prior.id);
  assert.equal(period.routineName, seed.standalone);
  assert.doesNotMatch(JSON.stringify(period), /已确认 8 项|王珂负责/u);
  assert.equal((await (await fetch(detailUrl(seed.prior))).json()).period.previous, undefined);

  for (const width of [1280, 375, 1920]) {
    const colorScheme = width === 375 ? 'dark' : 'light';
    const viewport = { width, height: width === 375 ? 812 : 960 };
    const context = await browser.newContext({ viewport, colorScheme, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    let priorReads = 0;
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('request', r => {
      if (r.url() === pageUrl(seed.prior)) priorReads++;
      if (r.method() !== 'GET' && /\/(?:routines|tasks|goals|messages)(?:\/|$)/u.test(r.url())) {
        report.writes.push(new URL(r.url()).pathname);
      }
    });
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    const panel = await history(page);
    const editions = panel.getByRole('region', { name: '版本文字变化' });
    const periods = panel.getByRole('region', { name: '两期文字变化' });
    assert.match(await panel.locator('.result-period').innerText(), /每周更新验收进展.*11\/20/u);
    assert.equal(await editions.locator('.removed pre').innerText(), '已确认 11 项，待核对 1 项。');
    assert.equal(await editions.locator('.added pre').innerText(), '12 项全部确认。');
    await editions.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: join(out, `history-editions-${width}.png`) });
    assert.equal(priorReads, 0, 'viewing history alone must not read the previous period');
    if (width === 1280) {
      await page.route(pageUrl(seed.prior), r => r.fulfill({ status: 503, json: { message: '模拟断开' } }), { times: 1 });
    }
    await button(panel, '对比上期').click();
    if (width === 1280) await button(panel, '重试对比').click();
    await periods.waitFor();
    assert.equal(await editions.count(), 0);
    assert.equal(await periods.locator('.removed pre').innerText(), '已确认 8 项，待核对 4 项。');
    assert.equal(await periods.locator('.added pre').innerText(), '12 项全部确认。');
    assert.equal(await panel.getByLabel('对比版本').inputValue(), 'prior-period');
    assert.equal(await panel.locator('.goal-compare-source').count(), 2);
    assert.match(await panel.locator('.goal-compare-source').last().innerText(), /本期.*11\/20 .*第 2 版/u);
    await panel.locator('.goal-comparison').evaluate(el => el.scrollIntoView({ block: 'center' }));
    assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page.screenshot({ path: join(out, `history-periods-${width}.png`) });
    await button(panel, '收起对比').click();
    await editions.waitFor();
    assert.equal(await periods.count(), 0);
    if (width === 1280) {
      await switchDuringLookup(page, panel);
      await panel.getByLabel('选择版本').selectOption(seed.update.id);
      await editions.waitFor();
    }
    await panel.getByLabel('对比版本').selectOption({ label: '上期交付' });
    await periods.waitFor();
    await panel.getByLabel('选择版本').selectOption(seed.current.id);
    await button(panel, '打开第 1 版').waitFor();
    assert.equal(await periods.count(), 0, 'the previous version selection cannot survive an edition switch');
    await button(panel, '对比上期').click();
    assert.equal(await periods.locator('.added pre').innerText(), '已确认 11 项，待核对 1 项。');
    if (width === 1920) {
      await button(panel, '取消保存').click();
      await button(panel, '保存为成果').waitFor();
      assert.equal(await panel.locator('.result-period').count(), 0);
      assert.equal(await periods.count(), 0);
      await button(panel, '保存为成果').click();
      await button(panel, '对比上期').click();
      await periods.waitFor();
    }
    if (width === 375) {
      await page.route(pageUrl(seed.prior), r => r.fulfill({ status: 503, json: { message: '模拟断开' } }), { times: 1 });
    }
    await panel.locator('.goal-compare-source').first().click();
    if (width === 375) await button(panel, '重试打开').click();
    const reader = page.locator('.page-document');
    await reader.waitFor();
    assert.match(await reader.innerText(), /已确认 8 项/u);
    assert.doesNotMatch(await reader.innerText(), /已确认 11 项|12 项全部确认/u);
    await button(page, '关闭文档').click();
    await periods.waitFor();
    assert.equal(await panel.getByLabel('选择版本').inputValue(), seed.current.id);
    assert.equal(await periods.locator('.added pre').innerText(), '已确认 11 项，待核对 1 项。');
    await button(panel, '收起对比').evaluate(el => {
      if (document.activeElement !== el) throw new Error('closing the document should return focus to the comparison');
    });
    if (width === 375) {
      await saveElsewhere(seed.prior, false);
      await periods.waitFor({ state: 'detached' });
      await panel.locator('.goal-compare-toggle').waitFor({ state: 'detached' });
      await saveElsewhere(seed.prior, true);
      await button(panel, '对比上期').waitFor();
      assert.equal(await periods.count(), 0);
      await button(panel, '对比上期').click();
      assert.equal(await periods.locator('.added pre').innerText(), '已确认 11 项，待核对 1 项。');
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    report.cases.push({ width, colorScheme, priorReads });
    await context.close();
  }
  await missedEvents();
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.writes, Array(2).fill(`/api/tasks/${seed.current.taskId}/deliverable`));
  console.log(JSON.stringify(report));
} finally {
  await writeFile(join(out, 'result-periods.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
