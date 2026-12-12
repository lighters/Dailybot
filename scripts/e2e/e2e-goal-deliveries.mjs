// Cross a group chat and the history limit, then read the exact original, an edit and two later weekly reports.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const browser = await chromium.launch();
const report = { synthetic: true, cases: [], errors: [], mutations: [] };
const button = (root, name) => root.getByRole('button', { name, exact: true });
const route = edition => `**/api/pages/${encodeURIComponent(edition.id)}`;
const fault = request => request.fulfill({ status: 503, json: { message: '模拟中断' } });
const read = async path => {
  const response = await fetch(base + path);
  assert.equal(response.status, 200);
  return response.json();
};
async function rail(page, selector) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator(selector).click();
}
async function openGoal(page) {
  await rail(page, '.rail-goals');
  await page.locator('.side-panel .result-open', { hasText: seed.goalTitle }).click();
  await page.locator('.goal-runs .goal-run').first().waitFor();
}
const row = (page, edition) => page.locator(`.goal-run[data-task-id="${edition.taskId}"]`);
async function inspect(page, edition, expected, unexpected) {
  const reader = page.locator('.page-document');
  await reader.waitFor();
  assert.match(await reader.locator('.page-document-byline').innerText(), new RegExp(`第 ${edition.version} 版`));
  const body = await reader.innerText();
  assert.match(body, expected);
  assert.doesNotMatch(body, unexpected);
  assert.equal(await page.locator('.goal-runs').count(), 0);
  await button(page, '关闭文档').click();
  await row(page, edition).waitFor();
  assert.match(await page.locator('.side-panel').innerText(), new RegExp(seed.goalTitle));
}
async function race(page, one, two) {
  let unblock;
  const wait = new Promise(resolve => { unblock = resolve; });
  const started = new Promise(resolve => {
    void page.route(route(one), async intercepted => {
      resolve();
      await wait;
      await intercepted.continue();
    }, { times: 1 });
  });
  await row(page, one).locator('.goal-delivery-link').click();
  await started;
  await row(page, two).locator('.goal-delivery-link').click();
  await page.locator('.page-document').waitFor();
  const stale = page.waitForResponse(route(one));
  unblock();
  await stale;
  await inspect(page, two, /改到下周二/u, /负责人待定/u);
}
async function missedEvents() {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(8_000);
  page.on('pageerror', e => report.errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.route('**/api/events*', request => request.abort());
  const url = `${base}/api/tasks/${seed.second.taskId}/deliverable`;
  const progress = `/api/goals/${seed.goalId}/progress`;
  const save = async saved => {
    const response = await page.request.post(url, { data: { saved } });
    assert.equal(response.status(), 200);
  };
  await save(false);
  try {
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    await openGoal(page);
    const last = row(page, seed.last);
    const toggle = button(last, '对比上期');
    const source = last.locator('.goal-compare-source').first();
    await toggle.waitFor();
    assert.equal((await read(progress)).runs[0].comparison.previous.id, seed.revised.id);
    await save(true);
    await toggle.click();
    assert.match(await source.innerText(), /上期.*11\/9 /u, 'revalidate before comparing after a missed restoration');
    await last.getByText('没有文字变化。').waitFor();
    await button(last, '收起对比').click();

    await page.route(route(seed.second), fault, { times: 1 });
    await toggle.click();
    await button(last, '重试对比').waitFor();
    await save(false);
    await button(last, '重试对比').click();
    assert.match(await source.innerText(), /上期.*11\/2 .*第 2 版/u, 'retry must also check which prior period still exists');
    await source.click();
    await inspect(page, seed.revised, /林宁负责验收/u, /改到下周二/u);
    await button(last, '收起对比').click();
    await page.route(base + progress, fault, { times: 1 });
    await toggle.click();
    await last.getByRole('alert').filter({ hasText: '暂时无法核对上期交付' }).waitFor();
    assert.equal(await source.count(), 0, 'never display an outdated comparison after failing to verify progress');
    await button(last, '重试对比').click();
    await last.locator('.result-diff').waitFor();
    await button(last, '收起对比').click();
    const gate = Promise.withResolvers();
    await page.route(base + progress, async route => {
      const response = await route.fetch();
      await gate.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    const response = page.waitForResponse(base + progress);
    try {
      await toggle.click();
      await last.getByText('正在核对上期交付…').waitFor();
      await button(last, '收起对比').click();
    } finally {
      gate.resolve();
    }
    await (await response).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'a slow verification cannot reopen a collapsed row');
    report.recheckedOnRetry = true;
  } finally {
    await save(true);
    await page.close();
  }
}
try {
  await missedEvents();
  for (const width of [1280, 375, 1920]) {
    const colorScheme = width === 375 ? 'dark' : 'light';
    const viewport = { width, height: width === 375 ? 812 : 960 };
    const context = await browser.newContext({ viewport, colorScheme, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    page.on('pageerror', e => report.errors.push(e.message));
    page.on('request', req => {
      if (req.method() === 'GET' || !req.url().startsWith(base + '/api/')) return;
      const { pathname } = new URL(req.url());
      // Opening a bot's chat marks its notifications as seen. Reading a goal must make no other writes.
      if (!/^\/api\/bots\/[^/]+\/notifications\/seen$/u.test(pathname)) report.mutations.push(pathname);
    });
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    await rail(page, `.group-item[aria-label^="打开群聊 ${seed.groupName}"]`);
    await page.locator('#chat-composer').fill('群聊草稿保留');
    await openGoal(page);
    const first = row(page, seed.first);
    const second = row(page, seed.second);
    const last = row(page, seed.last);
    const failed = row(page, { taskId: seed.failed });
    const compare = second.getByRole('region', { name: '交付对比' });
    assert.equal(await first.locator('.goal-compare-toggle').count(), 0);
    assert.equal(await row(page, seed.unrelated).locator('.goal-compare-toggle').count(), 0);
    assert.equal(await failed.locator('.goal-delivery-link').count(), 0);
    assert.equal(await button(failed, '查看记录').count(), 1);
    if (width === 1280) await page.route(route(seed.revised), fault, { times: 1 });
    await button(second, '对比上期').click();
    if (width === 1280) await button(compare, '重试对比').click();
    await compare.locator('.result-diff').waitFor();
    const sources = compare.locator('.goal-compare-source');
    assert.match(await sources.first().innerText(), /上期.*11\/2 .*第 2 版/u);
    assert.match(await sources.last().innerText(), /本期.*11\/9 .*第 1 版/u);
    assert.deepEqual(await compare.locator('.removed pre').allInnerTexts(), ['定在周五。']);
    assert.deepEqual(await compare.locator('.added pre').allInnerTexts(), ['改到下周二。']);
    assert.doesNotMatch(await compare.innerText(), /同名计划|林宁|负责人待定/u);
    await compare.evaluate(node => node.scrollIntoView({ block: 'center' }));
    assert(await compare.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await page.screenshot({ path: join(out, `weekly-review-${width}.png`) });
    await sources.first().click();
    await inspect(page, seed.revised, /林宁负责验收/u, /负责人待定|改到下周二/u);
    await compare.locator('.result-diff').waitFor();
    assert.equal(await second.locator('.goal-delivery-link:focus').count(), 1, 'return to the row and comparison being read');
    if (width === 1280) await page.route(route(seed.first), fault, { times: 1 });
    await first.locator('.goal-delivery-link').click();
    if (width === 1280) await button(first, '重试打开').click();
    await inspect(page, seed.first, /负责人待定/u, /林宁|改到下周二/u);
    await button(second, '对比上期').click();
    await sources.last().click();
    await inspect(page, seed.second, /改到下周二/u, /定在周五/u);
    await button(second, '收起对比').click();
    await button(last, '对比上期').click();
    await last.getByText('没有文字变化。', { exact: true }).waitFor();
    assert.match(await last.locator('.goal-compare-source').first().innerText(), /上期.*11\/9 /u);
    await button(last, '收起对比').click();
    if (width === 1280) await race(page, seed.first, seed.last);
    if (width === 1920) {
      await button(last, '对比上期').click();
      await last.getByText('没有文字变化。', { exact: true }).waitFor();
      await page.route(route(seed.second), fault, { times: 1 });
      await last.locator('.goal-compare-source').first().click();
      await button(last, '重试打开').waitFor();
      const saved = `${base}/api/tasks/${seed.second.taskId}/deliverable`;
      const response = await page.request.post(saved, { data: { saved: false } });
      assert.equal(response.status(), 200);
      await second.locator('.goal-delivery-link').waitFor({ state: 'detached' });
      await last.locator('.goal-comparison').waitFor({ state: 'detached' });
      assert.equal(await button(last, '重试打开').count(), 0, 'a removed previous period cannot leave a stale retry');
      await button(last, '对比上期').click();
      assert.match(await last.locator('.goal-compare-source').first().innerText(), /上期.*11\/2 .*第 2 版/u);
      assert.equal((await read(`/api/goals/${seed.goalId}/progress`)).runs[0].comparison.previous.id, seed.revised.id);
    }
    await button(page, '关闭面板').click();
    await rail(page, `.group-item[aria-label^="打开群聊 ${seed.groupName}"]`);
    await page.waitForFunction(() => document.querySelector('#chat-composer')?.value === '群聊草稿保留');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    report.cases.push({ width, colorScheme, editions: 3, unchanged: true });
    await context.close();
  }
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.mutations, []);
  console.log(JSON.stringify(report));
} finally {
  await writeFile(join(out, 'goal-deliveries.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
