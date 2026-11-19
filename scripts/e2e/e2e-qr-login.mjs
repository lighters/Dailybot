import { createRequire } from 'node:module';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-18: Settings → 连接 → 企业微信 → 扫码登录 with the fake wecom-cli (tests/fixtures/wecom/fake-wecom-cli.mjs).
// Use an isolated host. The fake scans when this script writes `auth/scanned` in the current QR generation.
// Arguments: [seedJSON, outDir] or [outDir] with DAILYBOT_E2E_DATA_DIR, or legacy [outDir, stateDir, program].
const DEFAULT_PROGRAM = fileURLToPath(new URL('../../tests/fixtures/wecom/fake-wecom-cli.mjs', import.meta.url));
function resolveArgs() {
  const args = process.argv.slice(2);
  let out;
  let stateDir;
  let program = DEFAULT_PROGRAM;
  if (args.length >= 3) {
    [out, stateDir, program] = args;
  } else {
    out = args.length === 2 ? args[1] : args[0];
    const dataDir = process.env.DAILYBOT_E2E_DATA_DIR ?? '';
    stateDir = dataDir ? join(dataDir, 'connector-state', 'wecom') : '';
  }
  const userDataDir = join(homedir(), 'Library', 'Application Support', 'Dailybot');
  if (!out || !stateDir || resolve(stateDir).startsWith(userDataDir)) {
    throw new Error('e2e-qr-login.mjs 必须提供输出目录和临时宿主数据目录（DAILYBOT_E2E_DATA_DIR 或 stateDir），不能使用用户目录');
  }
  if (!existsSync(program)) throw new Error(`找不到 fake-wecom-cli：${program}`);
  return { out, stateDir, program };
}

const { out, stateDir, program } = resolveArgs();
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const results = { checks: [], ok: false };
const check = (name, ok, detail) => results.checks.push({ name, ok: Boolean(ok), ...(detail ? { detail } : {}) });
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const loginPath = '/api/connectors/wecom/login';

async function openForm(viewport, colorScheme = 'light', expectedLoginFailure = false) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', colorScheme });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  page.on('pageerror', error => check(`no page error (${viewport.width})`, false, error.message));
  page.on('console', message => {
    const expected = expectedLoginFailure && message.location().url.endsWith(loginPath) && message.text().includes('502');
    if (message.type() === 'error' && !expected) check(`no console error (${viewport.width})`, false, message.text());
  });
  await page.goto(`${base}/#settings/connections`);
  // The CLI row, not 企业微信（大渊）.
  const row = page.locator('.connector-row', { has: page.locator('strong', { hasText: /^企业微信$/u }) });
  await row.getByRole('button', { name: /^(连接|重新连接|更换账号)$/u }).click();
  return { context, page, row };
}

async function feedbackInView(feedback) {
  return feedback.evaluate(async element => {
    await new Promise(resolve => requestAnimationFrame(resolve));
    const actions = element.closest('form').querySelector('.connector-form-actions');
    const buttons = actions.querySelectorAll('button');
    return buttons.length > 0 && [element, actions, ...buttons].every(target => {
      const rect = target.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) return false;
      for (let parent = target.parentElement; parent; parent = parent.parentElement) {
        if (!/(auto|scroll|hidden)/.test(getComputedStyle(parent).overflowY)) continue;
        const bounds = parent.getBoundingClientRect();
        if (rect.top < bounds.top || rect.bottom > bounds.bottom) return false;
      }
      return true;
    });
  });
}

async function startLogin(page, row, name) {
  const terminal = row.locator('details.connector-terminal');
  check(`terminal route folded (${name})`, !(await terminal.evaluate(node => node.open)));
  await terminal.locator('summary').click();
  await row.getByLabel('wecom-cli 程序路径（可选）').fill(program);
  const paths = (await terminal.locator('small').allTextContents()).join(' ');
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
  check(`entire QR and cancel visible without test scrolling (${name})`, await feedbackInView(qr));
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

async function checkMissingCli(viewport) {
  const { context, page, row } = await openForm(viewport, 'light', true);
  const release = Promise.withResolvers();
  const routePattern = `**${loginPath}`;
  try {
    const terminal = row.locator('details.connector-terminal');
    await terminal.locator('summary').click();
    await row.getByLabel('wecom-cli 程序路径（可选）').fill(resolve(out, 'missing-wecom-cli'));
    await terminal.locator('summary').click();
    await page.route(routePattern, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      await release.promise;
      return route.fulfill({ response });
    });
    const response = page.waitForResponse(reply => reply.url().endsWith(loginPath) && reply.request().method() === 'POST');
    const scan = row.getByRole('button', { name: '扫码登录' });
    await scan.click();
    const preparing = row.getByRole('status').filter({ hasText: '正在准备扫码登录' });
    await preparing.waitFor();
    check(`starting feedback and control stay visible (${viewport.width})`, await feedbackInView(preparing));
    check(`starting feedback and locked scan button (${viewport.width})`, (await scan.getAttribute('aria-disabled')) === 'true');
    await page.screenshot({ path: join(out, `qr-login-preparing-${viewport.width}.png`) });
    release.resolve();
    check(`host reports an actionable preflight error (${viewport.width})`, (await response).status() === 502);
    const alert = row.getByRole('alert').filter({ hasText: '未找到企业微信连接组件' });
    await alert.waitFor();
    check(`scan is available for retry (${viewport.width})`, await scan.isEnabled());
    check(`entire error and retry control stay visible (${viewport.width})`, await feedbackInView(alert));
    await page.screenshot({ path: join(out, `qr-login-missing-${viewport.width}.png`) });
    if (viewport.width === 375) {
      await page.unrouteAll({ behavior: 'wait' });
      await startLogin(page, row, 'retry-375');
      check('correcting the path in the same form clears the failure', (await row.getByRole('alert').count()) === 0);
      await row.getByRole('button', { name: '取消', exact: true }).click();
      await row.getByRole('status').filter({ hasText: '已取消扫码登录' }).waitFor();
    }
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
}

async function checkInstallPrompt(viewport, approve) {
  const { context, page, row } = await openForm(viewport, 'light', true);
  const scan = row.getByRole('button', { name: '扫码登录' });
  const downloads = async () => (await (await fetch(`${base}/__e2e/wecom-downloads`)).json()).count;
  const release = () => fetch(`${base}/__e2e/wecom-downloads/release`, { method: 'POST' });
  try {
    await scan.click();
    const dialog = page.getByRole('alertdialog', { name: '安装企业微信连接组件？' });
    await dialog.waitFor();
    check(`prompt precedes any package download (${viewport.width})`, (await downloads()) === 0);
    const cancel = dialog.getByRole('button', { name: '取消', exact: true });
    const install = dialog.getByRole('button', { name: '安装并继续', exact: true });
    await page.keyboard.press('Shift+Tab');
    check(`confirm dialog traps reverse Tab (${viewport.width})`, await install.evaluate(node => node === document.activeElement));
    await page.keyboard.press('Tab');
    check(`confirm dialog traps forward Tab (${viewport.width})`, await cancel.evaluate(node => node === document.activeElement));
    await page.screenshot({ path: join(out, `qr-login-install-offer-${viewport.width}.png`) });
    if (!approve) {
      await cancel.click();
      await dialog.waitFor({ state: 'hidden' });
      check(`cancel leaves no package download (${viewport.width})`, (await downloads()) === 0);
      check(`cancel restores scan button focus (${viewport.width})`, await scan.evaluate(node => node === document.activeElement));
      return;
    }

    const confirmed = page.waitForRequest(request => request.url().endsWith(loginPath) && request.method() === 'POST');
    await install.click();
    check('confirmation sends explicit consent', (await confirmed).postDataJSON().installOfficialCli === true);
    const progress = row.getByRole('status').filter({ hasText: '正在下载安装企业微信连接组件' });
    await progress.waitFor();
    const close = row.getByRole('button', { name: '关闭', exact: true });
    check('close during installation is named 关闭', await close.isVisible());
    check('install progress and controls stay in view', await feedbackInView(progress));
    await page.waitForFunction(async () => (await (await fetch('/__e2e/wecom-downloads')).json()).count === 1);
    await close.click();
    await row.getByRole('button', { name: '连接', exact: true }).click();
    await progress.waitFor();
    check('reopening restores the active installation without a second download', (await downloads()) === 1);
    await page.screenshot({ path: join(out, 'qr-login-installing.png') });
    await release();
    const qr = row.getByRole('img', { name: /登录二维码/u });
    await qr.waitFor();
    await page.waitForFunction(() => {
      const image = document.querySelector('.connector-login-qr');
      return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
    });
    check('one confirmed download continues directly to QR', (await downloads()) === 1);
    await page.screenshot({ path: join(out, 'qr-login-after-install.png') });
    await row.getByRole('button', { name: '取消', exact: true }).click();
    await row.getByRole('status').filter({ hasText: '已取消扫码登录' }).waitFor();
  } finally {
    if (approve) await release();
    await context.close();
  }
}

let thrown = false;
try {
  await checkMissingCli({ width: 375, height: 812 });
  await checkMissingCli({ width: 1280, height: 800 });
  await checkMissingCli({ width: 1920, height: 1080 });
  await checkInstallPrompt({ width: 375, height: 812 }, false);
  await checkInstallPrompt({ width: 1920, height: 1080 }, false);
  await checkInstallPrompt({ width: 1280, height: 800 }, true);

  // Phone: start, then cancel.
  {
    const { context, page, row } = await openForm({ width: 375, height: 812 });
    try {
      await startLogin(page, row, '375');
      await page.keyboard.press('Enter');
      await row.getByRole('status').filter({ hasText: '已取消扫码登录' }).waitFor();
      const focused = await page.evaluate(() => document.activeElement?.textContent);
      check('focus returns to 扫码登录 after cancel (375)', focused === '扫码登录', focused);
      check('QR gone after cancel (375)', (await row.locator('.connector-login-qr').count()) === 0);
      const view = await page.evaluate(async () => (await fetch('/api/connectors/wecom/login')).json());
      check('host reports cancelled (375)', view.state === 'cancelled', JSON.stringify(view));
      await page.screenshot({ path: join(out, 'qr-login-cancelled-375.png') });
    } finally {
      await context.close();
    }
  }

  // Wide: switching and reloading resume the same host session without DELETE or a new POST.
  {
    const { context, page, row } = await openForm({ width: 1920, height: 1080 });
    try {
      const mutations = [];
      page.on('request', request => {
        if (request.url().endsWith('/api/connectors/wecom/login') && request.method() !== 'GET') {
          mutations.push(request.method());
        }
      });
      await startLogin(page, row, '1920');
      let pendingRead;
      await page.route('**/api/connectors/wecom/login', route => {
        if (route.request().method() === 'GET' && !pendingRead) pendingRead = route;
        else return route.continue();
      });
      await page.waitForRequest(request => request.url().endsWith('/api/connectors/wecom/login') && request.method() === 'GET');
      const notion = page.locator('.connector-row', { hasText: 'Notion' });
      await notion.getByRole('button', { name: '连接', exact: true }).click();
      await pendingRead.fulfill({ json: { state: 'done', qr: false, qrVersion: 1 } });
      await page.unroute('**/api/connectors/wecom/login');
      await notion.locator('.connector-form').waitFor();
      check('late status from previous form leaves the selected form open', await notion.locator('.connector-form').isVisible());
      await row.getByRole('button', { name: '连接', exact: true }).click();
      await row.getByRole('img', { name: /登录二维码/u }).waitFor();
      check('switching back restores waiting QR', true);
      await page.reload();
      await row.getByRole('button', { name: '连接', exact: true }).click();
      await row.getByRole('img', { name: /登录二维码/u }).waitFor();
      check('refresh and reopen restores waiting QR without starting or cancelling', mutations.join(',') === 'POST', mutations.join(','));
      check('resumed QR and cancel are visible', await feedbackInView(row.locator('.connector-login-qr')));
      await page.screenshot({ path: join(out, 'qr-login-resumed-1920.png') });
      // Only the status projection is held at verifying; cancellation must still reach the real test host.
      await page.route('**/api/connectors/wecom/login', route => {
        if (route.request().method() === 'GET') {
          return route.fulfill({ json: { state: 'verifying', qr: false, qrVersion: 1 } });
        }
        return route.continue();
      });
      await row.getByRole('status').filter({ hasText: '已扫码，正在确认登录' }).waitFor();
      await row.getByRole('button', { name: '取消', exact: true }).click();
      await page.unroute('**/api/connectors/wecom/login');
      check('explicit cancel remains callable during verification', mutations.join(',') === 'POST,DELETE', mutations.join(','));
      await row.getByRole('status').filter({ hasText: '已取消扫码登录' }).waitFor();
    } finally {
      await context.close();
    }
  }

  // Dark: the QR keeps its white ground.
  {
    const { context, page, row } = await openForm({ width: 1280, height: 800 }, 'dark');
    try {
      await startLogin(page, row, 'dark-1280');
      const ground = await row.locator('.connector-login-qr').evaluate(node => getComputedStyle(node).backgroundColor);
      check('QR on white in dark mode', ground === 'rgb(255, 255, 255)', ground);
      await page.keyboard.press('Enter');
      await row.getByRole('status').filter({ hasText: '已取消扫码登录' }).waitFor();
    } finally {
      await context.close();
    }
  }

  // Desktop: start, scan, connected.
  {
    const { context, page, row } = await openForm({ width: 1280, height: 800 });
    try {
      await startLogin(page, row, '1280');
      const generations = join(stateDir, 'generations');
      const candidates = existsSync(generations)
        ? readdirSync(generations).map(name => join(generations, name))
        : [stateDir];
      const waiting = candidates.filter(dir => existsSync(join(dir, 'login-qr.png')));
      if (waiting.length !== 1) throw new Error(`Expected exactly one active login QR, found ${waiting.length}`);
      writeFileSync(join(waiting[0], 'auth', 'scanned'), '');
      await row.getByText('已连接 · 张三').waitFor({ timeout: 15_000 });
      check('connected after the scan (1280)', true);
      const focused = await page.evaluate(() => document.activeElement?.textContent);
      check('focus lands on the row’s 更换账号 when the form closes (1280)', focused === '更换账号', focused);
      await page.screenshot({ path: join(out, 'qr-login-connected-1280.png') });
    } finally {
      await context.close();
    }
  }
} catch (error) {
  thrown = true;
  check('unexpected error', false, error instanceof Error ? error.message : String(error));
  throw error;
} finally {
  await browser.close();
  results.ok = !thrown && results.checks.every(item => item.ok);
  writeFileSync(join(out, 'qr-login-e2e.json'), `${JSON.stringify(results, null, 2)}\n`);
}
console.log(JSON.stringify(results, null, 2));
if (!results.ok) process.exitCode = 1;
