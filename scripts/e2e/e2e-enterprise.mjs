import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE;
const out = resolve(process.argv[2]);
const report = { synthetic: true, checks: [], errors: [] };
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
try {
  const response = await fetch(`${base}/__e2e/enterprise`);
  assert(response.ok);
  const fixture = await response.json();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.goto(`${base}/#settings/models`);
  const enterprise = page.locator('.settings-group', { has: page.getByRole('heading', { name: '企业授权', exact: true }) });
  const field = enterprise.getByLabel('企业授权码', { exact: true });
  await field.waitFor();
  for (const theme of ['light', 'dark']) for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.screenshot({ path: resolve(out, `enterprise-inactive-${theme}-${width}.png`), animations: 'disabled' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  await field.fill('invalid-code');
  await enterprise.getByRole('button', { name: '验证并启用' }).click();
  await enterprise.getByRole('alert').waitFor();
  assert.equal(await field.inputValue(), 'invalid-code');
  report.checks.push('invalid authorization remains editable and does not enable enterprise');
  await field.fill(fixture.code);
  await enterprise.getByRole('button', { name: '验证并启用' }).click();
  await enterprise.getByRole('button', { name: '停用企业模型' }).waitFor();
  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: resolve(out, `enterprise-active-${width}.png`), animations: 'disabled' });
  }
  await page.reload();
  await enterprise.getByRole('button', { name: '停用企业模型' }).waitFor();
  report.checks.push('activation persists after reload without exposing the code');
  assert(!(await page.locator('body').innerText()).includes(fixture.code));
  if (!fixture.fixed) {
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    await page.locator('#chat-composer').fill('请说一句你好');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await page.getByText('企业模型合成回复', { exact: true }).waitFor();
    const after = await (await fetch(`${base}/__e2e/enterprise`)).json();
    assert.equal(after.calls, 1);
    report.checks.push('real product chat and Pi route to the enterprise gateway exactly once');
  } else {
    const status = await (await fetch(`${base}/api/models`)).json();
    assert.equal(status.enterprise.mode, 'fixed');
    assert.equal((await (await fetch(`${base}/__e2e/enterprise`)).json()).calls, 0);
    report.checks.push('fixed code enables only the configured direct route; no model call during activation');
  }
  await page.goto(`${base}/#settings/models`);
  await enterprise.getByRole('button', { name: '停用企业模型' }).click();
  await field.waitFor();
  assert.equal(await field.inputValue(), '');
  report.checks.push('disable removes authorization and returns to manual configuration');
  assert.deepEqual(report.errors, []);
} finally {
  await browser.close();
  await writeFile(resolve(out, 'enterprise.json'), JSON.stringify(report, null, 2));
}
