import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Empty data directory first run: one connect entry on the welcome card, opening 设置 -> 模型服务 -> 添加服务,
// returning/closing back to the same single entry with restored focus and zero task/message side effects.
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
if (!out) throw new Error('Expected output directory');
mkdirSync(out, { recursive: true });

async function readJson(path) {
  const response = await fetch(`${base}${path}`);
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  return response.json();
}

const initialStatus = await readJson('/api/status');
const mainBot = (await readJson('/api/bots')).bots.find(bot => bot.isMain);
assert(mainBot, 'Expected auto-created main bot on empty host');

const results = {};
const failures = [];
let browser;

try {
  browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
  for (const [name, width, height] of [['desktop', 1280, 720], ['wide', 1920, 1080], ['phone', 375, 812]]) {
    const errors = [];
    let context;
    try {
      context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(base);
      await page.locator('.connect-card').waitFor();
      await page.locator('.simulation-strip').waitFor();

      const connect = page.getByRole('button', { name: /^(连接模型|输入邀请码)$/u });
      await connect.waitFor();
      const before = await connect.count();
      const stripButtonsBefore = await page.locator('.simulation-strip button').count();
      const beforeOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      await page.screenshot({ path: `${out}/first-run-${name}-20261022.png` });

      await connect.click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      const title = dialog.locator('#settings-section-title');
      await title.filter({ hasText: /^模型服务$/u }).waitFor();
      const modelsHash = await page.evaluate(() => location.hash);
      const connectDialogCount = await page.locator('.connect-model-dialog').count();
      const addService = dialog.getByRole('button', { name: '添加服务', exact: true });
      await addService.waitFor();
      const modelsOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );

      await addService.click();
      await title.filter({ hasText: /^添加模型服务$/u }).waitFor();
      await dialog.getByRole('textbox', { name: '查找模型服务', exact: true }).waitFor();
      const providerChoices = await dialog.locator('.settings-provider-choice').count();
      const catalogOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      await page.screenshot({ path: `${out}/first-run-${name}-add-service-20261022.png` });

      await dialog.locator('.settings-pane').getByRole('button', { name: '模型服务', exact: true }).click();
      await title.filter({ hasText: /^模型服务$/u }).waitFor();
      await addService.waitFor();

      await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
      await dialog.waitFor({ state: 'detached' });

      const after = await connect.count();
      const afterVisible = await connect.isVisible();
      const stripButtonsAfter = await page.locator('.simulation-strip button').count();
      const afterHash = await page.evaluate(() => location.hash);
      const inertCount = await page.evaluate(() => document.querySelectorAll('[inert]').length);
      const focusReturned = await connect.evaluate(element => document.activeElement === element);
      const afterOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );

      const statusAfter = await readJson('/api/status');
      const chatAfter = await readJson(`/api/bots/${encodeURIComponent(mainBot.botId)}/chat`);
      const entry = {
        initialMode: initialStatus.mode,
        before,
        stripButtonsBefore,
        modelsHash,
        connectDialogCount,
        providerChoices,
        after,
        afterVisible,
        stripButtonsAfter,
        afterHash,
        inertCount,
        focusReturned,
        beforeOverflow,
        modelsOverflow,
        catalogOverflow,
        afterOverflow,
        modeAfter: statusAfter.mode,
        liveRequestsAfter: statusAfter.liveRequests ?? 0,
        tasksAfter: chatAfter.tasks.length,
        messagesAfter: chatAfter.messages.length,
        errors,
      };
      results[name] = entry;
      const ok = initialStatus.mode === 'simulation'
        && before === 1
        && stripButtonsBefore === 0
        && modelsHash === '#settings/models'
        && connectDialogCount === 0
        && providerChoices > 0
        && after === 1
        && afterVisible
        && stripButtonsAfter === 0
        && afterHash === ''
        && inertCount === 0
        && focusReturned
        && beforeOverflow <= 0
        && modelsOverflow <= 0
        && catalogOverflow <= 0
        && afterOverflow <= 0
        && statusAfter.mode === 'simulation'
        && (statusAfter.liveRequests ?? 0) === 0
        && chatAfter.tasks.length === 0
        && chatAfter.messages.length === 0
        && errors.length === 0;
      if (!ok) failures.push(name);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      results[name] = { ...(results[name] ?? {}), errors };
      failures.push(name);
    } finally {
      await context?.close();
    }
  }
} finally {
  try {
    await browser?.close();
  } catch (error) {
    failures.push(`cleanup:${error instanceof Error ? error.message : String(error)}`);
  }
  writeFileSync(`${out}/first-run-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
}

console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
