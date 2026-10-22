import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-18: Settings → 连接 → 企业微信 → 扫码登录 with the fake wecom-cli (tests/fixtures/wecom/fake-wecom-cli.mjs).
// The host's data directory must hold connector-state/wecom/scenario.json with {"auth":"unauthorized"}; the fake
// "scans" when this script writes `scanned` into that directory. Arguments: output directory, the wecom state
// directory, the fake program's absolute path. Exits 1 when a check fails.
const [out, stateDir, program] = process.argv.slice(2);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = { checks: [] };
const check = (name, ok, detail) => results.checks.push({ name, ok: Boolean(ok), ...(detail ? { detail } : {}) });

async function openForm(viewport, colorScheme = 'light') {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', colorScheme });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  page.on('console', message => {
    if (message.type() === 'error') check(`no console error (${viewport.width})`, false, message.text());
  });
  await page.goto(`${base}/#settings/connections`);
  // The CLI row, not 企业微信（大渊）.
  const row = page.locator('.connector-row', { has: page.locator('strong', { hasText: /^企业微信$/u }) });
  await row.getByRole('button', { name: /^(连接|重新填写)$/u }).click();
  await row.getByLabel('wecom-cli 程序路径（可选）').fill(program);
  return { page, row };
}

async function startLogin(page, row, name) {
  const terminal = row.locator('details.connector-terminal');
  check(`terminal route folded (${name})`, !(await terminal.evaluate(node => node.open)));
  await terminal.locator('summary').click();
  const paths = await terminal.locator('small').textContent();
  check(`state directory shown once, in the command (${name})`, paths?.split(stateDir).length === 2, paths);
  const verify = await row.locator('button[type="submit"]').textContent();
  check(`terminal check named as such (${name})`, verify === '已在终端登录，验证', verify);
  await terminal.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, `qr-login-form-${name}.png`) });
  await terminal.locator('summary').click();
  await row.getByRole('button', { name: '扫码登录' }).focus();
  await page.keyboard.press('Enter');
  const qr = row.getByRole('img', { name: /登录二维码/u });
  await qr.waitFor();
  await page.waitForFunction(() => {
    const image = document.querySelector('.connector-login-qr');
    return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
  });
  await qr.scrollIntoViewIfNeeded();
  const status = await row.getByRole('status').textContent();
  check(`status asks for the scan (${name})`, status?.includes('请用手机上的企业微信扫码'), status);
  const buttons = await row.locator('.connector-form-actions button').allTextContents();
  check(`one 取消 while waiting (${name})`, buttons.length === 1 && buttons[0] === '取消', buttons.join('/'));
  const focused = await page.evaluate(() => document.activeElement?.textContent);
  check(`focus moves to 取消 (${name})`, focused === '取消', focused);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  check(`no horizontal scroll (${name})`, !overflow);
  await page.screenshot({ path: join(out, `qr-login-waiting-${name}.png`) });
}

// Phone: start, then cancel.
{
  const { page, row } = await openForm({ width: 375, height: 812 });
  await startLogin(page, row, '375');
  await page.keyboard.press('Enter');
  await row.getByRole('status').filter({ hasText: '已取消扫码登录' }).waitFor();
  const focused = await page.evaluate(() => document.activeElement?.textContent);
  check('focus returns to 扫码登录 after cancel (375)', focused === '扫码登录', focused);
  check('QR gone after cancel (375)', (await row.locator('.connector-login-qr').count()) === 0);
  const view = await page.evaluate(async () => (await fetch('/api/connectors/wecom/login')).json());
  check('host reports cancelled (375)', view.state === 'cancelled', JSON.stringify(view));
  await page.screenshot({ path: join(out, 'qr-login-cancelled-375.png') });
  await page.context().close();
}

// Wide: the waiting state; then opening another connector's form ends it with a note.
{
  const { page, row } = await openForm({ width: 1920, height: 1080 });
  await startLogin(page, row, '1920');
  await page.locator('.connector-row', { hasText: 'Notion' }).getByRole('button', { name: '连接' }).click();
  const note = page.getByRole('status').filter({ hasText: '已取消企业微信的扫码登录' });
  await note.waitFor();
  const view = await page.evaluate(async () => (await fetch('/api/connectors/wecom/login')).json());
  check('another form ends the waiting login (1920)', view.state === 'cancelled', JSON.stringify(view));
  await page.context().close();
}

// Dark: the QR keeps its white ground.
{
  const { page, row } = await openForm({ width: 1280, height: 800 }, 'dark');
  await startLogin(page, row, 'dark-1280');
  const ground = await row.locator('.connector-login-qr').evaluate(node => getComputedStyle(node).backgroundColor);
  check('QR on white in dark mode', ground === 'rgb(255, 255, 255)', ground);
  await page.keyboard.press('Enter');
  await row.getByRole('status').filter({ hasText: '已取消扫码登录' }).waitFor();
  await page.context().close();
}

// Desktop: start, scan, connected.
{
  const { page, row } = await openForm({ width: 1280, height: 800 });
  await startLogin(page, row, '1280');
  writeFileSync(join(stateDir, 'scanned'), '');
  await row.getByText('已连接 · zhangsan').waitFor({ timeout: 15_000 });
  check('connected after the scan (1280)', true);
  const focused = await page.evaluate(() => document.activeElement?.textContent);
  check('focus lands on the row’s 重新填写 when the form closes (1280)', focused === '重新填写', focused);
  await page.screenshot({ path: join(out, 'qr-login-connected-1280.png') });
  await page.context().close();
}

await browser.close();
results.ok = results.checks.every(item => item.ok);
writeFileSync(join(out, 'qr-login-e2e.json'), `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
if (!results.ok) process.exitCode = 1;
