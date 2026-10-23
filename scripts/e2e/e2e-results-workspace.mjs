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
  const workerApp = await openApplication({ dataDir: process.argv[3], delayMs: 1 });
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
    const message = await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('exit', () => reject(new Error('Persistence worker exited before saving')));
      worker.once('error', reject);
    });
    const exited = once(worker, 'exit');
    worker.kill('SIGKILL');
    const [, signal] = await exited;
    assert.equal(signal, 'SIGKILL');
    const recovered = await openApplication({ dataDir: dir, delayMs: 1 });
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

// Run after pnpm build using pw-local node; a matching managed Chromium and isolated context are required.
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright');
const output = resolve(process.argv[2] ?? '/tmp/dailybot-results-evidence');
await mkdir(output, { recursive: true });
const dataDir = await mkdtemp(join(tmpdir(), 'dailybot-results-e2e-'));
const app = await openApplication({ dataDir, delayMs: 1 });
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
  browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  const message = page.locator(`#task-message-${short.taskId}-assistant`);
  // The card keeps 复制 and 继续修改 in sight; the other actions are in its 更多 menu.
  const fromMenu = async (scope, name, options = {}) => {
    await scope.getByRole('button', { name: '更多', exact: true }).click(options);
    await scope.getByRole('menuitem', { name, exact: true }).click(options);
  };
  const status = (scope, kind) => scope.locator('.deliverable-status', { hasText: new RegExp(`^${kind} ·`, 'u') });
  await message.getByRole('button', { name: '保存为成果', exact: true }).click();
  await status(message, '成果').waitFor();
  await fromMenu(message, '不算成果');
  await message.getByRole('button', { name: '保存为成果', exact: true }).waitFor();
  await page.reload();
  await message.getByRole('button', { name: '保存为成果', exact: true }).waitFor();
  assert.equal(app.deliverables.forTask(short.taskId).excluded, true);
  await message.getByRole('button', { name: '保存为成果', exact: true }).click();
  await status(message, '成果').waitFor();

  const v2 = page.locator(`#task-message-${second.taskId}-assistant`);
  await status(v2, '成果候选').waitFor();
  await v2.getByRole('button', { name: '保存为成果', exact: true }).click();
  await status(v2, '成果').waitFor();
  await fromMenu(v2, '预览与版本');
  const modal = page.getByRole('dialog', { name: '验收周报' });
  await modal.getByText('| 周岚 | 11月3日 |', { exact: true }).waitFor();
  assert.equal(await modal.getByLabel('对比版本').locator('option').count(), 2);
  await modal.getByText('当前版全文 · 第 2 版', { exact: true }).click();
  await modal.locator('[tabindex="0"]:visible').waitFor();
  await modal.getByRole('button', { name: '关闭成果预览' }).focus();
  for (let index = 0; index < 12; index++) {
    await page.keyboard.press('Tab');
    assert.equal(await modal.evaluate(el => el.contains(document.activeElement)), true,
      `Focus escaped to ${await page.evaluate(() => document.activeElement?.outerHTML)}`);
  }
  await page.screenshot({ path: join(output, 'result-versions-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await modal.evaluate(el => el.scrollWidth > el.clientWidth), false);
  assert.equal(await modal.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.left + 20, box.top + 20));
  }), true);
  await page.screenshot({ path: join(output, 'result-versions-mobile.png') });
  await page.setViewportSize({ width: 1280, height: 820 });
  await modal.getByRole('button', { name: '关闭成果预览' }).click();
  const downloaded = page.waitForEvent('download');
  await fromMenu(v2, '下载文档（HTML，可打印成 PDF）');
  const file = await downloaded;
  assert.match(file.suggestedFilename(), /验收周报-第2版-\d{8}\.html/u);
  const filePath = join(output, file.suggestedFilename());
  await file.saveAs(filePath);
  const html = await readFile(filePath, 'utf8');
  assert.ok(html.includes('<table') && html.includes('周岚') && html.includes('模拟 Provider'));

  await page.locator('.rail-results').click();
  await page.getByLabel('搜索成果').fill('验收周报');
  let releaseSave;
  const saveGate = new Promise(resolve => { releaseSave = resolve; });
  await page.route(`**/api/tasks/${short.taskId}/deliverable`, async route => {
    await saveGate;
    await route.continue();
  });
  await fromMenu(message, '不算成果', { force: true });
  await page.locator('.results-filter-disclosure summary').click();
  await page.locator('.results-filters select').selectOption(other.botId);
  releaseSave();
  await message.getByRole('button', { name: '保存为成果', exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.result-entry').length === 1);
  await page.locator('.results-candidates summary').click();
  await page.locator('.result-entry').getByRole('button', { name: '预览与版本' }).click();
  await page.getByRole('dialog').getByText('这是另一位助手的独立成果。', { exact: true }).waitFor();
  await page.getByRole('dialog').getByRole('button', { name: '继续修改这一版' }).click();
  await page.waitForFunction(id => localStorage.getItem('dailybot.selected') === id, other.botId);
  await page.locator('.revision-chip').waitFor();
  assert.equal(await page.locator('.side-panel').count(), 0);
  // The next step is to say what to change: the keyboard lands in the composer, not on the page.
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'chat-composer');
  assert.deepEqual(errors, []);
  await verifyKilledHost();
  await writeFile(join(output, 'result-smoke.json'), JSON.stringify({
    passed: true, manualSave: true, restoredAfterReload: true, sameRootComparison: true,
    mobileNoOverflow: true, html: file.suggestedFilename(), crossBotRevision: true,
    filterDuringSave: true, keyboardTrap: true, excludedAfterSigkill: true, errors,
  }, null, 2));
  console.log('Results browser acceptance passed.');
} finally {
  await browser?.close();
  await server.close();
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
}
