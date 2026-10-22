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

async function openForm(viewport) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  page.on('console', message => {
    if (message.type() === 'error') check(`no console error (${viewport.width})`, false, message.text());
  });
  await page.goto(`${base}/#settings/connections`);
  const row = page.locator('.connector-row', { hasText: '企业微信' });
  await row.getByRole('button', { name: /^(连接|重新填写)$/u }).click();
  await row.getByLabel('wecom-cli 程序路径（可选）').fill(program);
  return { page, row };
}

async function startLogin(page, row, name) {
  const paths = await row.locator('.connector-login-paths').textContent();
  check(`state directory shown (${name})`, paths?.includes(stateDir), paths);
  await row.locator('.connector-login-paths').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, `qr-login-form-${name}.png`) });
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

// Wide: the waiting state only.
{
  const { page, row } = await openForm({ width: 1920, height: 1080 });
  await startLogin(page, row, '1920');
  await row.getByRole('button', { name: '取消' }).click();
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
  await page.screenshot({ path: join(out, 'qr-login-connected-1280.png') });
  await page.context().close();
}

await browser.close();
results.ok = results.checks.every(item => item.ok);
writeFileSync(join(out, 'qr-login-e2e.json'), `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
if (!results.ok) process.exitCode = 1;
