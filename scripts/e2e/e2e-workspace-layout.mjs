import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const out = process.argv[3];
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = [];
const sections = ['general', 'notifications', 'models', 'connections', 'channels', 'appshots', 'computer',
  'search', 'memory', 'skills', 'permissions', 'usage', 'updates'];
try {
  for (const width of [1280, 1920, 800, 375]) {
    const context = await browser.newContext({ viewport: { width, height: width === 1920 ? 1080 : 900 },
      colorScheme: 'light', deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.rail', 'expanded');
    });
    await page.goto(base);
    await page.addStyleTag({ content: '*{animation:none!important;transition:none!important}' });
    await page.locator('.bot-heading').waitFor();
    if (width <= 800) {
      assert.equal(await page.locator('.sidebar').isVisible(), false, 'desktop expansion cannot open phone drawer');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.sidebar'))), false);
      await page.locator('.mobile-menu').click();
      assert.equal(await page.locator('.sidebar').isVisible(), true);
      const close = await page.locator('.rail-toggle').boundingBox();
      assert.equal(close.width, 44, 'drawer close remains an icon button');
      assert.equal(close.height, 44);
      await page.locator('.nav-scrim').click({ position: { x: width - 8, y: 40 } });
      assert.equal(await page.locator('.sidebar').isVisible(), false);
      await page.evaluate(() => localStorage.setItem('dailybot.rail', 'collapsed'));
      await page.reload();
      await page.locator('.mobile-menu').click();
      const collapsedClose = await page.locator('.rail-toggle').boundingBox();
      assert.equal(collapsedClose.width, 44, 'collapsed desktop preference preserves drawer close size');
      assert.equal(collapsedClose.height, 44);
      await page.locator('.rail-toggle').click();
      assert.equal(await page.locator('.sidebar').isVisible(), false);
    }
    if (width > 800) {
      for (const box of await page.locator('.sidebar.expanded .rail-button').evaluateAll(nodes =>
        nodes.map(node => node.getBoundingClientRect().height))) assert.ok(box >= 44, 'expanded navigation hit size');
    }
    const geometry = [];
    for (const text of ['给 Daily 交代一件事', '第一行资料\n第二行资料\n第三行资料', '']) {
      await page.locator('#chat-composer').fill(text);
      const value = await page.evaluate(() => {
        const input = document.querySelector('#chat-composer');
        const style = getComputedStyle(input);
        const rect = input.getBoundingClientRect();
        const buttons = ['.composer-plus', '.composer-bottom>button'].map(selector => {
          const box = document.querySelector(selector).getBoundingClientRect();
          return { height: box.height, center: box.y + box.height / 2 };
        });
        return { height: rect.height, lineHeight: Number.parseFloat(style.lineHeight),
          lastLineCenter: rect.bottom - Number.parseFloat(style.paddingBottom) - 12, buttons };
      });
      assert.equal(value.lineHeight, 24);
      for (const button of value.buttons) {
        assert.equal(button.height, 44);
        assert.ok(Math.abs(button.center - value.lastLineCenter) <= 1, 'composer last line aligns with actions');
      }
      geometry.push(value);
    }
    await page.screenshot({ path: join(out, `workspace-chat-${width}.png`) });
    for (const section of sections) {
      await page.goto(`${base}/#settings/${section}`);
      await page.locator('#settings-section-title').waitFor();
      await page.waitForTimeout(100);
      assert.equal(await page.locator('.settings-dialog [aria-current=page]').count(), 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: join(out, `workspace-settings-${section}-${width}.png`) });
    }
    await page.goto(`${base}/#settings/models`);
    await page.getByRole('button', { name: '添加服务', exact: true }).click();
    await page.getByRole('textbox', { name: '查找模型服务' }).fill('DeepSeek');
    await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
    await page.locator('.connection-row').waitFor();
    await page.screenshot({ path: join(out, `workspace-provider-${width}.png`) });
    await page.goto(base);
    await page.route('**/api/models', async route => {
      const response = await route.fetch();
      const state = await response.json();
      const provider = state.connections.find(item => item.authTypes.some(auth => auth.type === 'oauth'));
      state.login = { status: 'pending', providerId: provider.providerId, message: '合成授权等待状态' };
      await route.fulfill({ response, json: state });
    });
    await page.goto(`${base}/#settings/models`);
    await page.getByRole('button', { name: '继续连接', exact: true }).click();
    await page.locator('.connection-row', { hasText: '合成授权等待状态' }).waitFor();
    await page.unroute('**/api/models');
    await page.goto(base);
    await page.route('**/api/models', route => route.abort());
    await page.goto(`${base}/#settings/models`);
    await page.locator('.settings-dialog [role=alert]').waitFor();
    assert.equal(await page.locator('#settings-section-title').innerText(), '模型服务');
    report.push({ width, geometry, closedDrawer: true, settings: sections, pendingAndFailure: true });
    await context.close();
  }
} finally {
  writeFileSync(join(out, 'workspace-layout.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
