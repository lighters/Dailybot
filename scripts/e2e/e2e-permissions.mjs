import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-16 Settings → 权限 on a host seeded by seed-permissions.mts. Usage: node e2e-permissions.mjs <seed json> <out dir>.
// Screenshots at 1280 / 1920 / 375 light and 1280 dark, then one revoke whose effect is read back in 助手详情 → 连接.
// Exits 1 when a rule fails. Changes data (one grant is revoked), so run it last on its host.
const seed = JSON.parse(process.argv[2]);
const outDir = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, runs: [], failures: [] };
const fail = (run, rule, detail) => report.failures.push({ run, rule, detail });
const RUNS = [
  ['desktop', { width: 1280, height: 720 }, 'light'],
  ['wide', { width: 1920, height: 1000 }, 'light'],
  ['phone', { width: 375, height: 812 }, 'light'],
  ['desktop-dark', { width: 1280, height: 720 }, 'dark'],
];

async function openPermissions(page) {
  await page.goto(`${base}/#settings/permissions`);
  await page.waitForSelector('.settings-pane h3');
  await page.waitForTimeout(300);
}

for (const [name, viewport, colorScheme] of RUNS) {
  const ctx = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await openPermissions(page);
  const groups = (await page.locator('.settings-pane .settings-group > h3').allInnerTexts()).map(t => t.trim());
  const rows = (await page.locator('.settings-pane .settings-row strong').allInnerTexts()).map(t => t.trim());
  const empty = await page.locator('.settings-pane .settings-note', { hasText: '没有授予任何权限' }).count();
  const hScroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  report.runs.push({ name, viewport, colorScheme, groups, rows, empty, hScroll, errors });
  if (groups.join(' ') !== 'Daily 会议助手 研究助手 这台电脑') fail(name, 'one-group-per-assistant-main-first', groups);
  // A grant saved with a title shows it instead of the raw id; one saved before titles were kept shows its id.
  if (!rows.includes('GitHub：acme/handbook') || !rows.includes('飞书：群 · 项目周会群')) fail(name, 'grants-listed', rows);
  if (rows.some(row => row.includes('oc_synthetic_weekly'))) fail(name, 'title-not-raw-id', rows);
  // Writability is per item: the Feishu chat can be sent to; the mailbox only read.
  const notes = (await page.locator('.settings-pane .settings-row small').allInnerTexts()).map(t => t.trim());
  if (!notes.includes('群或文档 · 可读写，发送前先确认')) fail(name, 'chat-writable', notes);
  if (empty !== 1) fail(name, 'empty-assistant-says-so', empty);
  if (hScroll > 0) fail(name, 'horizontal-scroll', hScroll);
  await page.screenshot({ path: join(outDir, `permissions-${name}.png`) });
  await page.locator('.settings-pane').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(outDir, `permissions-${name}-end.png`) });
  if (errors.length) fail(name, 'page-errors', errors);
  await ctx.close();
}

// Revoke one repository, then read the assistant's own page: the overview and 助手详情 show the same record.
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, colorScheme: 'light', deviceScaleFactor: 1 });
const page = await ctx.newPage();
await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
await openPermissions(page);
const revoke = page.getByRole('button', { name: 'Daily的GitHub仓库“acme/handbook”', exact: false });
if ((await revoke.count()) !== 1) fail('revoke', 'one-revoke-per-item', await revoke.count());
await revoke.click();
// A connector revoke reaches running work at once, so it asks first: focus on 取消, says how to grant again.
const dialog = page.locator('[role="alertdialog"]');
await dialog.waitFor();
const asked = { text: await dialog.innerText(), focused: await page.evaluate(() => document.activeElement?.textContent) };
if (asked.focused !== '取消' || !asked.text.includes('助手详情 → 能力 → 连接')) fail('revoke', 'connector-revoke-asks-first', asked);
// Latin names are set off from Chinese with a space in visible text.
if (!asked.text.includes('撤销 Daily 的 GitHub 仓库“acme/handbook”？')) fail('revoke', 'title-spacing', asked);
await page.screenshot({ path: join(outDir, 'permissions-confirm-desktop.png') });
await dialog.getByRole('button', { name: '撤销' }).click();
await page.waitForFunction(() =>
  ![...document.querySelectorAll('.settings-pane strong')].some(el => el.textContent === 'GitHub：acme/handbook'));
const alerts = await page.locator('.settings-pane [role="alert"]').allInnerTexts();
if (alerts.length) fail('revoke', 'revoke-without-error', alerts);
// Focus moves to the row that took the revoked one's place, and the outcome is announced politely.
const after = async () => page.evaluate(() => ({
  focused: document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent,
  status: document.querySelector('.settings-pane [role="status"]')?.textContent,
}));
const connectorDone = await after();
if (connectorDone.focused !== '撤销Daily的技能“项目周报”' || !connectorDone.status?.startsWith('已撤销：Daily 的 GitHub 仓库')) {
  fail('revoke', 'focus-next-and-announce', connectorDone);
}
await page.screenshot({ path: join(outDir, 'permissions-revoked-desktop.png') });
// Web reading is frozen per task, so it is revoked at once without asking, and says so.
await page.getByRole('button', { name: '撤销Daily的读取公开网页与联网搜索' }).click();
await page.waitForFunction(() => document.querySelector('.settings-pane [role="status"]')?.textContent?.includes('读取公开网页'));
const webDone = await after();
if (await dialog.count() || webDone.focused !== '撤销Daily的GitHub仓库“acme/widgets”') fail('revoke', 'web-revoke-immediate', webDone);
report.focus = { asked, connectorDone, webDone };
const api = await page.evaluate(async id => (await (await fetch(`/api/bots/${id}/connectors/github`)).json()).resources, seed.main);
if (JSON.stringify(api) !== JSON.stringify(['acme/widgets'])) fail('revoke', 'grant-narrowed', api);
await page.locator('.settings-close').click();
await page.locator('.bot-heading').click();
await page.locator('.side-panel .panel-link', { hasText: '连接' }).click();
await page.waitForSelector('.side-panel .connector-row');
const line = await page.locator('.side-panel .connector-row', { hasText: 'GitHub' }).innerText();
if (!line.includes('acme/widgets') || line.includes('acme/handbook')) fail('revoke', 'assistant-page-agrees', line);
await page.screenshot({ path: join(outDir, 'permissions-revoked-details-desktop.png') });
report.revoke = { api, line };
await ctx.close();

await browser.close();
writeFileSync(join(outDir, 'permissions-e2e.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.failures.length ? report.failures : { ok: true, runs: report.runs.length }, null, 2));
process.exit(report.failures.length ? 1 : 0);
