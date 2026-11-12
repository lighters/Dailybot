import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use the isolated loopback Faux host');
const TITLE = '周会纪要（合成）';
const CONTENT = '# 周会纪要（合成）\n\n## 决定\n\n- 帮助页周一上线\n- 导出按钮本周修复\n\n## 待办\n\n- 截图（林宁）\n- 上线通知（负责人待核）';
const results = { errors: [], receipts: [] };
let browser;
async function api(path) {
  const response = await fetch(base + path);
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  return response.json();
}
async function page(viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const value = await context.newPage();
  value.on('pageerror', error => results.errors.push(error.message));
  await value.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return value;
}
async function shot(value, name) {
  await value.evaluate(() => document.fonts.ready);
  await value.screenshot({ path: `${out}/${name}`, animations: 'disabled' });
}
try {
  const initialStatus = await api('/api/status');
  assert.equal(initialStatus.mode, 'simulation');
  browser = await chromium.launch();
  const d = await page({ width: 1280, height: 720 });
  await d.goto(base);
  const card = d.locator('.proposal-card').filter({ hasText: '资料草稿' });
  await card.waitFor();
  assert.equal(await card.count(), 1);
  results.card = await card.textContent();
  results.previewFocusable = await card.locator('.proposal-preview').evaluate(node => node.tabIndex === 0);
  assert.equal(results.previewFocusable, true);
  assert.equal(await card.locator('.proposal-preview').textContent(), CONTENT);
  const before = await api(`/api/bots/${seed.botId}/details`);
  results.libraryBefore = before.library.length;
  assert.equal(results.libraryBefore, 0, 'A draft card does not yet create a Library note');
  await card.scrollIntoViewIfNeeded();
  await shot(d, 'library-draft-pending-desktop-20261021.png');
  const confirming = d.waitForResponse(response => response.url() === `${base}/api/proposals/${seed.proposalId}/confirm`
    && response.request().method() === 'POST');
  await card.getByRole('button', { name: '保存到资料', exact: true }).click();
  const response = await confirming;
  assert.equal(response.status(), 200);
  const confirmed = await response.json();
  assert.equal(confirmed.proposalId, seed.proposalId);
  assert.equal(confirmed.tool, 'library_write');
  assert.equal(confirmed.status, 'confirmed');
  results.receipts.push({ path: new URL(response.url()).pathname, status: response.status() });
  await card.locator('.proposal-result').waitFor();
  results.result = await card.locator('.proposal-result').innerText();
  await shot(d, 'library-draft-saved-desktop-20261021.png');
  const after = await api(`/api/bots/${seed.botId}/details`);
  assert.equal(after.library.length, 1);
  const note = after.library[0];
  assert.equal(note.title, TITLE);
  const full = await api(`/api/bots/${seed.botId}/library/${note.id}`);
  assert.equal(full.botId, seed.botId);
  assert.equal(full.title, TITLE);
  assert.equal(full.content, CONTENT);
  assert.equal(full.revision, 1);
  results.libraryAfter = after.library.map(value => value.title);
  results.saved = { id: full.id, revision: full.revision, bodyHash: createHash('sha256').update(full.content).digest('hex') };
  const m = await page({ width: 375, height: 812 });
  await m.goto(base);
  const reloaded = m.locator('.proposal-card.status-confirmed').filter({ hasText: TITLE });
  await reloaded.waitFor();
  assert.equal(await reloaded.getByRole('button', { name: '保存到资料', exact: true }).count(), 0);
  await reloaded.scrollIntoViewIfNeeded();
  await shot(m, 'library-draft-saved-phone-20261021.png');
  results.phone = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > innerWidth) };
  assert.equal(results.phone.horizontalScroll, false);
  const retained = (await api(`/api/bots/${seed.botId}/details`)).library;
  assert.equal(retained.length, 1);
  assert.equal(retained[0].id, note.id, 'Reloading the confirmed card never creates another note');
  assert.equal((await api(`/api/bots/${seed.botId}/library/${note.id}`)).content, CONTENT);
  assert.equal((await api('/api/status')).liveRequests, initialStatus.liveRequests);
} catch (error) {
  results.errors.push(error instanceof Error ? error.message : String(error));
} finally {
  try {
    await browser?.close();
  } catch (error) {
    results.errors.push(`Cleanup: ${String(error)}`);
  }
  writeFileSync(`${out}/library-draft-e2e-20261021.json`, JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results));
process.exitCode = results.errors.length ? 1 : 0;
