import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const out = process.argv[2];
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { fixture: 'Synthetic local provider; real HTTP/storage; no external account', verified: [] };
const json = async path => (await fetch(`${base}${path}`)).json();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await page.goto(base);
  const welcomeConnect = page.locator('.welcome-onboarding-actions').getByRole('button', { name: '连接模型服务' });
  await welcomeConnect.waitFor();
  assert.equal(await page.locator('.connect-card').count(), 0, 'unconfigured welcome omits .connect-card');
  await welcomeConnect.click();
  await page.locator('#settings-section-title', { hasText: '模型服务' }).waitFor();
  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.getByText('填写 API key', { exact: true }).click();
  const field = page.locator('.api-key-form input');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    for (const width of [1280, 1920, 375]) {
      await page.setViewportSize({ width, height: 900 });
      const geometry = await field.evaluate(input => {
        const form = input.closest('form');
        const button = form.querySelector('button');
        const label = form.querySelector('label');
        const box = input.getBoundingClientRect();
        const action = button.getBoundingClientRect();
        return {
          width: box.width, height: box.height, radius: getComputedStyle(input).borderRadius,
          background: getComputedStyle(input).backgroundColor,
          themedBackground: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
          buttonHeight: action.height, below: action.top >= box.bottom,
          leftAligned: Math.abs(box.left - label.getBoundingClientRect().left) < 1,
          overflow: document.documentElement.scrollWidth > innerWidth,
          help: Boolean(document.getElementById(input.getAttribute('aria-describedby'))),
        };
      });
      assert.ok(geometry.height >= 44 && geometry.buttonHeight >= 44, 'field and button have 44px targets');
      assert.ok(geometry.width <= 480 && geometry.radius === '10px', 'shared settings field geometry');
      assert.ok(geometry.below && geometry.leftAligned && geometry.help && !geometry.overflow);
      assert.equal(await field.evaluate(input => {
        const probe = document.createElement('span');
        probe.style.background = 'var(--bg)';
        document.body.append(probe);
        const expected = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return getComputedStyle(input).backgroundColor === expected;
      }), true, 'field uses the current theme, not native gray');
      await page.screenshot({ path: join(out, `model-key-${theme}-${width}.png`), animations: 'disabled' });
      report.verified.push(`${theme}/${width}: shared field, stacked layout, target size, no overflow`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  const requests = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/connections/deepseek/api-key')) {
      const body = request.postDataJSON();
      requests.push({ verify: body.verify });
    }
  });
  await field.fill('synthetic-invalid-401');
  await page.getByRole('button', { name: '连接并验证', exact: true }).click();
  await page.locator('.settings-pane [role=alert]').waitFor();
  assert.equal(await field.inputValue(), 'synthetic-invalid-401', 'failed verification preserves input');
  const failed = await json('/api/models');
  assert.equal(failed.connections.find(item => item.providerId === 'deepseek').status, 'disconnected');
  assert.equal((await json('/__e2e/state')).liveCalls, 0, 'verification leaves task request budget untouched');
  await page.screenshot({ path: join(out, 'workspace-model-verification-failed.png'), animations: 'disabled' });
  await field.fill('synthetic-valid');
  await page.getByRole('button', { name: '连接并验证', exact: true }).click();
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  await page.locator('.connect-toast', { hasText: '模型已连接，可以发送了' }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === 'chat-composer');
  assert.equal(await page.locator('.welcome-onboarding').count(), 0, 'valid connect leaves onboarding welcome');
  assert.equal((await json('/api/status')).mode, 'live', 'valid connect switches status to live');
  assert.equal(requests.length, 2);
  assert.ok(requests.every(request => request.verify === true));
  await page.locator('.account-button').click();
  await page.getByRole('menuitem', { name: '设置…' }).click();
  await page.locator('.settings-nav').getByRole('button', { name: '模型服务', exact: true }).click();
  await page.locator('#settings-section-title', { hasText: '模型服务' }).waitFor();
  const card = page.locator('.settings-provider', { hasText: 'DeepSeek' });
  await card.getByRole('button', { name: '管理', exact: true }).waitFor();
  report.verified.push('invalid key not saved', 'input retained', 'valid key connected',
    'verification requested', 'budget preserved', 'connect returned focus to composer');
  await page.screenshot({ path: join(out, 'workspace-model-connected.png'), animations: 'disabled' });
  await card.getByRole('button', { name: '管理', exact: true }).click();
  await page.locator('.connection-status.connected').waitFor();
  await page.getByRole('button', { name: '断开', exact: true }).click();
  await page.locator('.connection-status.disconnected').waitFor();
  await page.locator('.settings-back-button').click();
  assert.equal(await page.locator('.settings-provider', { hasText: 'DeepSeek' }).count(), 0);
  report.verified.push('disconnect read back');
} finally {
  writeFileSync(join(out, 'workspace-models.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
