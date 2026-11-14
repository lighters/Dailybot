import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openFixtures } from './results-saved-host.mts';

// Usage: node scripts/e2e/e2e-results-saved.mjs <output directory> (or <manifest.json> <output directory>)
const [arg1, arg2] = process.argv.slice(2);
const outDir = arg2 ?? arg1;
assert(outDir, 'An output directory (or manifest.json and output directory) is required');
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
mkdirSync(outDir, { recursive: true });
const report = { startedAt: new Date().toISOString(), simulation: true, cases: [], failures: [] };

async function waitDeliverables(page, expected = {}) {
  const waitSelection = selection => page.waitForResponse(response => {
    const url = new URL(response.url());
    if (url.pathname !== '/api/deliverables' || response.request().method() !== 'GET') return false;
    if (url.searchParams.get('selection') !== selection) return false;
    for (const [key, value] of Object.entries(expected)) {
      if ((url.searchParams.get(key) ?? '') !== value) return false;
    }
    return response.ok();
  });
  await Promise.all([waitSelection('saved'), waitSelection('candidate')]);
}

async function openResults(page) {
  const panel = page.locator('.results-panel[aria-label="已保存成果"]');
  if (!await panel.isVisible()) {
    const closeStage = page.getByRole('button', { name: '关闭文档', exact: true });
    if (await closeStage.isVisible()) await closeStage.click();
    const closePanel = page.getByRole('button', { name: '关闭面板', exact: true });
    if (await closePanel.isVisible()) await closePanel.click();
    if (await page.locator('.mobile-menu').isVisible() && !await page.locator('.sidebar.open').count()) {
      await page.locator('.mobile-menu').click();
    }
    const deliverablesLoaded = waitDeliverables(page);
    const inboxLoaded = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/inbox' && response.request().method() === 'GET' && response.ok(),
    );
    await page.locator('.rail-results').click();
    await page.locator('.results-search').waitFor();
    await Promise.all([deliverablesLoaded, inboxLoaded]);
  }
  await page.waitForFunction(() => !document.querySelector('.results-search')?.disabled);
}

async function settled(page) {
  await page.waitForFunction(() => {
    const search = document.querySelector('.results-search');
    if (!search || search.disabled) return false;
    const results = document.querySelector('.results-panel:not(.inbox-panel)');
    const inbox = document.querySelector('.inbox-panel');
    if (!results || !inbox) return false;
    if (results.querySelector('[role="status"]') || inbox.querySelector('[role="status"]')) return false;
    const savedCount = results.querySelector('h3 span')?.textContent?.trim() ?? '';
    const candCount = results.querySelector('.results-candidates summary span')?.textContent?.trim() ?? '';
    const inboxCount = inbox.querySelector('h3 span')?.textContent?.trim() ?? '';
    return /^\d+$/u.test(savedCount) && /^\d+$/u.test(candCount) && inboxCount !== '' && inboxCount !== '—';
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function snapshot(page) {
  return page.locator('.side-panel').evaluate(panel => ({
    text: panel.innerText,
    headings: [...panel.querySelectorAll('h3')].map(h => h.textContent),
    entries: [...panel.querySelectorAll('.result-entry')].map(e => ({
      text: e.innerText, visible: Boolean(e.getClientRects().length),
    })),
    disclosures: [...panel.querySelectorAll('details')].map(d => ({ className: d.className, open: d.open })),
  }));
}

let hosted;
let browser;
try {
  hosted = arg2 ? undefined : await openFixtures();
  const { fixtures } = hosted ? hosted.manifest : JSON.parse(readFileSync(arg1, 'utf8'));
  assert(fixtures.every(f => /^http:\/\/127\.0\.0\.1:\d+$/u.test(f.base) && f.dataDir.includes('dailybot-results-saved-')));
  const fixture = name => fixtures.find(f => f.scenario === name);
  browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME || undefined });

  const run = async (viewportName, scenario, name, action) => {
    const f = fixture(scenario);
    const context = await browser.newContext({
      viewport: viewportName === 'phone' ? { width: 375, height: 812 } : { width: 1280, height: 800 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    const entry = { viewport: viewportName, scenario, name, errors };
    try {
      await page.goto(f.base);
      await page.locator('.chat-header').waitFor();
      await openResults(page);
      await settled(page);
      entry.before = await snapshot(page);
      entry.evidence = await action(page, f);
      entry.horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.equal(entry.horizontalOverflow, 0, 'No document horizontal overflow');
      assert.deepEqual(errors, [], 'No browser runtime errors');
      entry.passed = true;
    } catch (error) {
      entry.passed = false;
      entry.error = String(error);
      report.failures.push({ viewport: viewportName, name, error: entry.error });
    }
    await page.screenshot({ path: join(outDir, `${viewportName}-${name}.png`) });
    entry.after = await snapshot(page).catch(() => undefined);
    report.cases.push(entry);
    console.log(JSON.stringify({ viewport: viewportName, name, passed: entry.passed, error: entry.error }));
    await context.close();
  };

  for (const viewport of ['desktop', 'phone']) {
    await run(viewport, 'candidates', 'zero-saved-candidates-recoverable', async page => {
      const heading = await page.locator('.results-panel:not(.inbox-panel) h3').first().innerText();
      assert.match(heading, /已保存\s*0/u, 'Candidates must not count as saved');
      const disclosure = page.locator('details.results-candidates');
      assert.equal(await disclosure.count(), 1, 'Candidate discovery has a real disclosure');
      assert.equal(await disclosure.getAttribute('open'), null, 'Candidates are collapsed by default');
      assert.match(await page.locator('.results-panel:not(.inbox-panel)').innerText(), /还没有.*保存|尚未.*保存|没有已保存/u);
      const summary = disclosure.locator('summary');
      assert(await summary.isVisible(), 'Candidate entry is discoverable');
      const bounds = await summary.boundingBox();
      if (viewport === 'phone') assert(bounds.y + bounds.height < 812, 'Candidate entry visible without scrolling');
      await summary.click();
      assert.equal(await disclosure.locator('.result-entry').count(), 2, 'Candidates remain recoverable');
      return { heading, bounds, candidates: await disclosure.locator('.result-entry').allInnerTexts() };
    });
    await run(viewport, 'overflow', 'old-saved-survives-55-candidates', async page => {
      const saved = page.locator('.result-open').filter({ hasText: '旧保存验收重点' });
      assert.equal(await saved.count(), 1, 'Filtering saved must happen before the newest-50 limit');
      assert(await saved.isVisible(), 'Old saved item visible in default section');
      const bounds = await saved.locator('strong').boundingBox();
      const filters = page.locator('details.results-filter-disclosure');
      assert.equal(await filters.count(), 1, 'Assistant and date controls have a disclosure');
      assert.equal(await filters.getAttribute('open'), null, 'Advanced filters default collapsed');
      if (viewport === 'phone') assert(bounds.y + bounds.height < 500, 'First saved title appears above 500px');
      return { bounds, heading: await page.locator('.results-panel:not(.inbox-panel) h3').first().innerText() };
    });
    await run(viewport, 'filters', 'query-assistant-date-both-sections', async (page, f) => {
      const candidates = page.locator('details.results-candidates');
      assert.equal(await candidates.count(), 1);
      await candidates.locator('summary').click();
      const search = page.getByRole('searchbox', { name: '搜索成果' });
      const titles = () => page.locator('.results-panel:not(.inbox-panel) .result-open strong').allInnerTexts();
      const qDone = waitDeliverables(page, { q: '青鸟' });
      await search.fill('青鸟');
      await qDone;
      await settled(page);
      assert.deepEqual((await titles()).sort(), ['青鸟保存甲', '青鸟候选甲'].sort(), 'Query filters both sections');
      await search.fill('');
      await page.locator('details.results-filter-disclosure summary').click();
      const botDone = waitDeliverables(page, { q: '', botId: f.beta.botId });
      await page.locator('.results-filters select').selectOption(f.beta.botId);
      await botDone;
      await settled(page);
      assert.deepEqual((await titles()).sort(), ['白鹭保存乙', '白鹭候选乙'].sort(), 'Assistant filters both sections');
      await page.locator('.results-filters select').selectOption('');
      await page.getByLabel('起始日期', { exact: true }).fill('2026-10-21');
      const dateDone = waitDeliverables(page, { q: '', botId: '', from: '2026-10-21', to: '2026-10-21' });
      await page.getByLabel('截止日期', { exact: true }).fill('2026-10-21');
      await dateDone;
      await settled(page);
      assert.deepEqual((await titles()).sort(), ['青鸟保存甲', '青鸟候选甲'].sort(), 'Shanghai date filters both sections');
      return { titles: await titles() };
    });
    await run(viewport, 'inbox', 'plan-results-and-unread-remain-readable', async page => {
      const inbox = page.locator('.inbox-panel');
      assert.match(await inbox.locator('h3').innerText(), /1 条未读/u);
      assert(await inbox.getByText('合成周报计划', { exact: false }).first().isVisible());
      assert(await inbox.locator('.inbox-entry.unread').isVisible());
      assert.match(await inbox.locator('.inbox-upcoming').innerText(), /合成周报计划/u);
      assert.match(await inbox.locator('.inbox-entry').innerText(), /仍有一项待核/u);
      return { heading: await inbox.locator('h3').innerText(), entries: await inbox.locator('.inbox-entry').allInnerTexts() };
    });
  }

  await run('desktop', 'candidates', 'save-remove-restore-refresh-count', async (page, f) => {
    const target = f.records[0];
    await page.getByRole('button', { name: '关闭面板', exact: true }).click();
    await page.locator('.bot-item[aria-label^="打开 验收甲"]').click();
    const message = page.locator(`#task-message-${target.taskId}-assistant`);
    await message.getByRole('button', { name: '保存为成果', exact: true }).click();
    await message.locator('.page-card').waitFor();
    await openResults(page);
    await settled(page);
    assert.match(await page.locator('.results-panel:not(.inbox-panel) h3').first().innerText(), /已保存\s*1/u);
    await page.reload();
    await page.locator('.chat-header').waitFor();
    await openResults(page);
    await settled(page);
    assert.match(await page.locator('.results-panel:not(.inbox-panel) h3').first().innerText(), /已保存\s*1/u);
    const savedRow = page.locator('.results-panel:not(.inbox-panel) > .result-entry').filter({ hasText: target.title });
    await savedRow.getByRole('button', { name: '历史与管理', exact: true }).click();
    await page.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
    const history = page.getByRole('region', { name: '历史与管理', exact: true });
    const refreshed = waitDeliverables(page, { q: '' });
    await history.getByRole('button', { name: '取消保存', exact: true }).click();
    await history.getByRole('button', { name: '保存为成果', exact: true }).waitFor();
    await refreshed;
    await history.getByRole('button', { name: '返回成果', exact: true }).click();
    await settled(page);
    assert.match(await page.locator('.results-panel:not(.inbox-panel) h3').first().innerText(), /已保存\s*0/u);
    await page.reload();
    await page.locator('.chat-header').waitFor();
    await openResults(page);
    await settled(page);
    assert.match(await page.locator('.results-panel:not(.inbox-panel) h3').first().innerText(), /已保存\s*0/u);
    await page.getByRole('button', { name: '关闭面板', exact: true }).click();
    await page.locator('.bot-item[aria-label^="打开 验收甲"]').click();
    await message.getByRole('button', { name: '保存为成果', exact: true }).click();
    await message.locator('.page-card').waitFor();
    await openResults(page);
    await settled(page);
    assert.match(await page.locator('.results-panel:not(.inbox-panel) h3').first().innerText(), /已保存\s*1/u);
    const response = await page.request.get(`${f.base}/api/tasks/${target.taskId}`);
    assert(response.ok());
    const savedList = await (await page.request.get(`${f.base}/api/deliverables?selection=saved`)).json();
    assert(savedList.deliverables.some(d => d.taskId === target.taskId));
    return { taskId: target.taskId, transitions: [0, 1, 1, 0, 1] };
  });
} finally {
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(outDir, 'results-saved.json'), `${JSON.stringify(report, null, 2)}\n`);
  await browser?.close();
  await hosted?.close();
}
if (report.failures.length) process.exitCode = 1;
