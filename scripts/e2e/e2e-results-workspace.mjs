import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { openApplication } from '../../dist/server/app/bootstrap.js';
import { createHttpServer } from '../../dist/server/api/routes.js';

if (process.argv[2] === '--persistence-worker') {
  const workerApp = await openApplication({ dataDir: process.argv[3], delayMs: 1, testSimulation: true });
  const bot = workerApp.bots.list().find(value => value.isMain);
  const task = workerApp.tasks.send(bot.botId, '合成持久性验收', 'kill-check');
  workerApp.tasks.finish(task.taskId, 'succeeded', '# 重启前取消的成果');
  workerApp.deliverables.setSaved(workerApp.tasks.get(task.taskId), false);
  process.send({ taskId: task.taskId });
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}

async function verifyKilledHost() {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-result-kill-'));
  const worker = spawn(process.execPath, [fileURLToPath(import.meta.url), '--persistence-worker', dir], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const timeout = setTimeout(() => worker.kill('SIGKILL'), 20_000);
  try {
    const message = await new Promise((resolvePromise, reject) => {
      worker.once('message', resolvePromise);
      worker.once('exit', () => reject(new Error('Persistence worker exited before saving')));
      worker.once('error', reject);
    });
    const exited = once(worker, 'exit');
    worker.kill('SIGKILL');
    const [, signal] = await exited;
    assert.equal(signal, 'SIGKILL');
    const recovered = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
    try {
      assert.equal(recovered.deliverables.forTask(message.taskId).excluded, true);
      assert.equal(recovered.deliverables.list().length, 0);
    } finally { await recovered.close(); }
  } finally {
    clearTimeout(timeout);
    if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
}

async function openResults(page) {
  const stageClose = page.getByRole('button', { name: '关闭文档', exact: true });
  if (await stageClose.isVisible()) await stageClose.click();
  const panelClose = page.getByRole('button', { name: '关闭面板', exact: true });
  if (await panelClose.isVisible()) await panelClose.click();
  await page.locator('.rail-results').click();
  await page.locator('.results-panel[aria-label="已保存成果"]').waitFor();
  await page.waitForFunction(() => !document.querySelector('.results-search')?.disabled);
}

// Run after pnpm build using pw-local node; a matching managed Chromium and isolated context are required.
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const output = resolve(process.argv[2] ?? '/tmp/dailybot-results-evidence');
await mkdir(output, { recursive: true });
const dataDir = await mkdtemp(join(tmpdir(), 'dailybot-results-e2e-'));
const app = await openApplication({ dataDir, delayMs: 1, testSimulation: true });
const server = await createHttpServer(app, { dataDir });
let browser;
try {
  const bot = app.bots.list().find(b => b.isMain);
  const first = app.tasks.send(bot.botId, '合成验收纪要', 'e2e-v1');
  const original = '# 验收周报\n\n结论：保持灰度。\n\n| 负责人 | 期限 |\n|---|---|\n| 林宁 | 待核 |';
  app.tasks.finish(first.taskId, 'succeeded', original);
  const d1 = app.deliverables.forTask(first.taskId);
  const second = app.tasks.send(bot.botId, '修订负责人和期限', 'e2e-v2', { revisionOf: d1.id });
  app.tasks.finish(second.taskId, 'succeeded', original.replace('林宁 | 待核', '周岚 | 11月3日'));
  const other = app.bots.create({ name: '合成资料助手', purpose: '隔离验收' }, 'e2e-other').bot;
  const unrelated = app.tasks.send(other.botId, '同名独立成果', 'e2e-unrelated');
  app.tasks.finish(unrelated.taskId, 'succeeded', '# 验收周报\n\n这是另一位助手的独立成果。');
  const short = app.tasks.send(bot.botId, '给一个短结论', 'e2e-short');
  app.tasks.finish(short.taskId, 'succeeded', '短结论：仍有一项待核，负责人和日期待核。');
  await server.listen({ host: '127.0.0.1', port: 0 });
  const origin = server.listeningOrigin;
  browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME || undefined });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(origin);

  const message = page.locator(`#task-message-${short.taskId}-assistant`);
  await message.getByRole('button', { name: '保存为成果', exact: true }).click();
  await message.locator('.page-card').waitFor();
  await openResults(page);
  const savedPanel = page.locator('.results-panel[aria-label="已保存成果"]');
  await savedPanel.locator('> .result-entry').filter({ hasText: '短结论' })
    .getByRole('button', { name: '历史与管理', exact: true }).click();
  await page.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
  const history = page.getByRole('region', { name: '历史与管理', exact: true });
  await history.getByRole('button', { name: '取消保存', exact: true }).click();
  await history.getByRole('button', { name: '保存为成果', exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭面板', exact: true }).click();
  await message.getByRole('button', { name: '保存为成果', exact: true }).waitFor();
  await page.reload();
  await message.getByRole('button', { name: '保存为成果', exact: true }).waitFor();
  assert.equal(app.deliverables.forTask(short.taskId).excluded, true);
  await message.getByRole('button', { name: '保存为成果', exact: true }).click();
  await message.locator('.page-card').waitFor();

  const v2 = page.locator(`#task-message-${second.taskId}-assistant`);
  await v2.getByRole('button', { name: '保存为成果', exact: true }).click();
  await v2.locator('.page-card', { hasText: '第 2 版' }).waitFor();
  await openResults(page);
  await savedPanel.locator('> .result-entry').filter({ hasText: '验收周报' })
    .getByRole('button', { name: '历史与管理', exact: true }).click();
  await page.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
  await page.locator('.result-diff').getByText('周岚 | 11月3日', { exact: false }).waitFor();
  assert.equal(await page.getByLabel('对比版本').locator('option').count(), 2);
  await page.getByRole('button', { name: '打开第 2 版', exact: true }).click();
  const stage = page.locator('.page-stage');
  await stage.waitFor();
  await stage.locator('.page-document').getByText('周岚', { exact: false }).waitFor();
  const closeStage = stage.getByRole('button', { name: '关闭文档', exact: true });
  assert.equal(await closeStage.evaluate(el => el === document.activeElement), true, 'Stage focuses 关闭文档');
  for (let index = 0; index < 3; index++) {
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.app-shell'))), true,
      'Stage keyboard navigation must not drop focus to the document body');
  }
  await page.screenshot({ path: join(output, 'result-versions-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await stage.evaluate(el => el.scrollWidth > el.clientWidth), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.equal(await stage.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.left + 20, box.top + 20));
  }), true);
  await page.screenshot({ path: join(output, 'result-versions-mobile.png') });
  await page.setViewportSize({ width: 1280, height: 820 });
  const downloaded = page.waitForEvent('download');
  await stage.locator('.page-share-trigger').click();
  await stage.getByRole('menuitem', { name: '下载 HTML', exact: true }).click();
  const file = await downloaded;
  assert.match(file.suggestedFilename(), /验收周报-第2版-\d{8}\.html/u);
  const filePath = join(output, file.suggestedFilename());
  await file.saveAs(filePath);
  const html = await readFile(filePath, 'utf8');
  assert.ok(html.includes('<table') && html.includes('周岚') && html.includes('模拟成果，不是真实模型生成'));
  await closeStage.click();

  await openResults(page);
  await savedPanel.locator('> .result-entry').filter({ hasText: '短结论' })
    .getByRole('button', { name: '历史与管理', exact: true }).click();
  await page.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
  let releaseSave;
  let saveStarted;
  const saveGate = new Promise(resolvePromise => { releaseSave = resolvePromise; });
  const saveReceived = new Promise(resolvePromise => { saveStarted = resolvePromise; });
  await page.route(`**/api/tasks/${short.taskId}/deliverable`, async route => {
    saveStarted();
    await saveGate;
    await route.continue();
  });
  const saveResponse = page.waitForResponse(response =>
    response.url().endsWith(`/api/tasks/${short.taskId}/deliverable`) && response.request().method() === 'POST');
  await history.getByRole('button', { name: '取消保存', exact: true }).click();
  await saveReceived;
  await history.getByRole('button', { name: '返回成果', exact: true }).click();
  await page.getByLabel('搜索成果').fill('验收周报');
  await page.locator('.results-filter-disclosure summary').click();
  await page.locator('.results-filters select').selectOption(other.botId);
  await page.waitForFunction(() => document.querySelectorAll('.results-panel[aria-label="已保存成果"] .result-entry').length === 1);
  const refreshed = ['saved', 'candidate'].map(selection => page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/deliverables' && url.searchParams.get('q') === '验收周报'
      && url.searchParams.get('botId') === other.botId && url.searchParams.get('selection') === selection;
  }));
  releaseSave();
  assert.equal((await saveResponse).status(), 200);
  await Promise.all(refreshed);
  await page.unroute(`**/api/tasks/${short.taskId}/deliverable`);
  assert.equal(app.deliverables.forTask(short.taskId).excluded, true);
  await page.waitForFunction(() => !document.querySelector('.results-search')?.disabled);
  assert.equal(await savedPanel.locator('.result-entry').count(), 1, 'Late save must preserve current filter');
  await page.getByLabel('搜索成果').fill('');
  await page.locator('.results-filters select').selectOption('');
  await page.waitForFunction(() => document.querySelectorAll('.results-panel[aria-label="已保存成果"] .result-entry').length > 1);
  let releaseStaleRead;
  const staleReadGate = new Promise(resolvePromise => { releaseStaleRead = resolvePromise; });
  await page.route('**/api/deliverables?*', async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('q') === '验收周报' && !url.searchParams.get('botId')) {
      await staleReadGate;
    }
    await route.continue();
  });
  const waitStaleSelection = selection => page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/deliverables'
      && url.searchParams.get('q') === '验收周报'
      && !url.searchParams.get('botId')
      && url.searchParams.get('selection') === selection;
  });
  const staleSaved = waitStaleSelection('saved');
  const staleCandidate = waitStaleSelection('candidate');
  await page.getByLabel('搜索成果').fill('验收周报');
  await page.locator('.results-filters select').selectOption(other.botId);
  await page.waitForFunction(() => document.querySelectorAll('.results-panel[aria-label="已保存成果"] .result-entry').length === 1);
  releaseStaleRead();
  await Promise.all([staleSaved, staleCandidate]);
  await page.evaluate(() => new Promise(resolvePromise => requestAnimationFrame(() => requestAnimationFrame(resolvePromise))));
  await page.unroute('**/api/deliverables?*');
  await page.waitForFunction(() => !document.querySelector('.results-search')?.disabled);
  assert.equal(await page.locator('.results-panel[aria-label="已保存成果"] .result-entry').count(), 1);
  await page.locator('.results-candidates summary').click();
  await page.locator('.results-candidates .result-open').filter({ hasText: '验收周报' }).click();
  const candidateMessage = page.locator(`#task-message-${unrelated.taskId}-assistant`);
  await candidateMessage.getByText('这是另一位助手的独立成果。', { exact: false }).waitFor();
  await page.waitForFunction(id => document.activeElement?.id === id, `task-message-${unrelated.taskId}-assistant`);
  assert.equal(app.deliverables.forTask(unrelated.taskId).excluded, undefined, 'Opening a candidate never saves it');
  assert.equal(await page.locator('.page-stage').count(), 0, 'Unsaved legacy candidate opens its original message');
  await openResults(page);
  await page.locator('.results-candidates summary').click();
  await page.locator('.results-candidates .result-entry').filter({ hasText: '验收周报' })
    .getByRole('button', { name: '历史与管理', exact: true }).click();
  await history.getByRole('button', { name: '保存为成果', exact: true }).click();
  await history.getByRole('button', { name: '取消保存', exact: true }).waitFor();
  assert.equal(app.deliverables.forTask(unrelated.taskId).excluded, false);
  await history.getByRole('button', { name: '返回成果', exact: true }).click();
  await savedPanel.locator('> .result-entry .result-open').filter({ hasText: '验收周报' }).click();
  await page.waitForFunction(id => localStorage.getItem('dailybot.selected') === id, other.botId);
  try {
    await page.locator('.page-document').getByText('这是另一位助手的独立成果。', { exact: false }).waitFor();
  } catch (error) {
    await writeFile(join(output, 'page-open-diagnostic.json'), JSON.stringify(await page.evaluate(() => ({
      selected: localStorage.getItem('dailybot.selected'),
      stage: document.querySelector('.page-stage')?.textContent,
      error: document.querySelector('.error-banner')?.textContent,
      heading: document.querySelector('.bot-heading')?.textContent,
    })), null, 2));
    throw error;
  }
  await page.locator('.page-companion').waitFor();
  assert.equal(await page.locator('.side-panel').count(), 0);
  await page.locator('#chat-composer').focus();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'chat-composer');
  assert.deepEqual(errors, []);
  await verifyKilledHost();
  await writeFile(join(output, 'result-smoke.json'), JSON.stringify({
    passed: true, manualSave: true, restoredAfterReload: true, sameRootComparison: true,
    mobileNoOverflow: true, html: file.suggestedFilename(), crossBotRevision: true,
    filterDuringSave: true, stageFocus: true, excludedAfterSigkill: true, errors,
  }, null, 2));
  console.log('Results browser acceptance passed.');
} finally {
  await browser?.close();
  await server.close();
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
}
