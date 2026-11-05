import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const out = process.argv[2];
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { fixture: 'Synthetic buttons using the shipped styles; no business actions', states: [] };
const cases = [
  ['settings', '', 'settings-button'], ['primary', '', 'settings-button primary'],
  ['danger', '', 'settings-button danger'], ['entry', 'details-entry', ''],
  ['empty', 'details-empty', ''], ['error', 'details-error', ''],
  ['details-primary', '', 'details-primary'], ['goal-danger', 'goal-actions', 'settings-button danger'],
];
try {
  for (const width of [1280, 1920, 375]) for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.addInitScript(theme => localStorage.setItem('dailybot.theme', theme), theme);
    await page.goto(base);
    await page.locator('.bot-heading').waitFor();
    await page.evaluate(cases => {
      const host = document.createElement('section');
      host.id = 'controls-acceptance';
      Object.assign(host.style, { position: 'fixed', inset: '16px', zIndex: '1000', padding: '24px',
        background: 'var(--bg)', display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: '16px', overflow: 'auto' });
      for (const [name, wrapper, buttonClass] of cases) {
        const row = document.createElement('div');
        row.className = wrapper;
        const button = document.createElement('button');
        button.className = buttonClass;
        button.dataset.case = name;
        button.textContent = name === 'goal-danger' ? '结束目标' : '检查操作';
        row.append(button);
        host.append(row);
      }
      document.body.append(host);
    }, cases);
    for (const state of ['default', 'hover', 'focus', 'disabled']) {
      let primaryColor;
      for (const [name] of cases) {
        const button = page.locator(`[data-case="${name}"]`);
        await page.mouse.move(2, 2);
        await button.evaluate(node => { node.disabled = false; node.blur(); });
        if (state === 'hover') await button.hover();
        if (state === 'focus') await button.focus();
        if (state === 'disabled') await button.evaluate(node => { node.disabled = true; });
        const metrics = await button.evaluate(node => {
          const box = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          const surface = getComputedStyle(node, '::before');
          const border = Number.parseFloat(surface.borderTopWidth) + Number.parseFloat(surface.borderBottomWidth);
          return { hitHeight: box.height, hitWidth: box.width, background: style.backgroundColor,
            surfaceBackground: surface.backgroundColor, opacity: style.opacity,
            surfaceHeight: Number.parseFloat(surface.height) + (surface.boxSizing === 'border-box' ? 0 : border),
            top: surface.top, bottom: surface.bottom, focused: document.activeElement === node, disabled: node.disabled };
        });
        assert.equal(metrics.background, 'rgba(0, 0, 0, 0)', `${name}/${state}: hit area must never form a second surface`);
        assert.equal(metrics.hitHeight, 44, `${name}/${state}: hit height`);
        assert.ok(metrics.hitWidth >= 44);
        assert.equal(metrics.surfaceHeight, 36, `${name}/${state}: visible surface`);
        assert.equal(metrics.top, '4px');
        assert.equal(metrics.bottom, '4px');
        if (state === 'focus') assert.equal(metrics.focused, true);
        if (state === 'disabled') {
          assert.equal(metrics.disabled, true);
          assert.equal(metrics.opacity, '0.55');
        }
        if (name === 'primary') primaryColor = metrics.surfaceBackground;
        if (name === 'details-primary') assert.equal(metrics.surfaceBackground, primaryColor, 'primary roles share state colors');
        report.states.push({ width, theme, name, state, ...metrics });
      }
      await page.screenshot({ path: join(out, `controls-${width}-${theme}-${state}.png`), animations: 'disabled' });
    }
    await context.close();
  }
} finally {
  writeFileSync(join(out, 'workspace-controls.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
