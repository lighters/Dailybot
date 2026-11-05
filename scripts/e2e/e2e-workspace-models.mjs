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
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.locator('.connect-card button').click();
  await page.locator('#settings-section-title', { hasText: '模型服务' }).waitFor();
  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.getByText('填写 API key', { exact: true }).click();
  const field = page.locator('.api-key-form input');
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
  await page.locator('.connection-status.connected').waitFor();
  await page.locator('.settings-back-button').click();
  const card = page.locator('.settings-provider', { hasText: 'DeepSeek' });
  await card.getByRole('button', { name: '管理', exact: true }).waitFor();
  assert.equal(requests.length, 2);
  assert.ok(requests.every(request => request.verify === true));
  report.verified.push('invalid key not saved', 'input retained', 'valid key connected', 'verification requested', 'budget preserved');
  await page.screenshot({ path: join(out, 'workspace-model-connected.png'), animations: 'disabled' });
  await card.getByRole('button', { name: '管理', exact: true }).click();
  await page.getByRole('button', { name: '断开', exact: true }).click();
  await page.locator('.connection-status.disconnected').waitFor();
  await page.locator('.settings-back-button').click();
  assert.equal(await page.locator('.settings-provider', { hasText: 'DeepSeek' }).count(), 0);
  report.verified.push('disconnect read back');
} finally {
  writeFileSync(join(out, 'workspace-models.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
