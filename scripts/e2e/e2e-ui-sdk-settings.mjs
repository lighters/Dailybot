import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = resolve(process.argv[2]);
const baseline = process.argv.includes('--baseline');
await mkdir(out, { recursive: true });
const report = { synthetic: true, baseline, screenshots: [], errors: [], contrast: [], keyboard: false, agent: false };
const root = resolve('web');
const harness = String.raw`
import '@ui-sdk/core/web.css';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createAgent } from '@ui-sdk/react/agent';
import { SettingsDialog } from '/src/SettingsDialog.tsx';
import { SettingsContext } from '/src/settings-context.ts';
import { applyTheme } from '/src/theme.ts';
import '/src/styles.css';
import '/src/details.css';
window.agentApproved = false;
const agent = createAgent({ allow: step => !step.confirm || window.agentApproved });
window.settingsAgent = agent;
window.copied = [];
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => window.copied.push(value) } });
window.writes = [];
window.releaseNotification = undefined;
window.slowInvite = false;
window.releaseInvite = undefined;
window.fetch = async (url, options = {}) => {
  if (options.method && options.method !== 'GET') window.writes.push(url);
  let body = {};
  if (url === '/api/devices/status') body = { localAuthorization: true, requiresPairing: true };
  if (url === '/api/devices/invite') {
    if (window.slowInvite) {
      await new Promise(resolve => { window.releaseInvite = resolve; });
      window.slowInvite = false;
      return new Response(JSON.stringify({ error: '合成配对失败，请重试' }), { status: 503 });
    }
    body = { enabled: true, pairingCode: 'synthetic-pair-code', urls: ['http://example.invalid'] };
  }
  if (url === '/api/notifications') body = { recent: [] };
  if (url === '/api/notifications/test') await new Promise(resolve => { window.releaseNotification = resolve; });
  if (url === '/api/health') body = { version: {
    version: '0.20261113.0', commit: '5ed4ded9', builtAt: '2026-11-13T00:00:00Z', dirty: false,
  } };
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
};
window.EventSource = class { addEventListener() {} removeEventListener() {} close() {} };
document.documentElement.dataset.shell = 'desktop';
function Harness() {
  const [section, setSection] = useState('general');
  const [theme, setTheme] = useState('light');
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState(true);
  window.showSection = setSection;
  window.setAuditTheme = value => { applyTheme(value); setTheme(value); };
  return <SettingsContext value={{ theme, showAll, onTheme: window.setAuditTheme,
    onToggleShowAll: () => setShowAll(value => !value), onModelsChanged: () => {} }}>
    <button id="open-settings" onClick={() => setOpen(true)}>打开设置</button>
    {open && <SettingsDialog section={section} onSection={setSection} onClose={() => setOpen(false)} />}
  </SettingsContext>;
}
createRoot(document.getElementById('root')).render(<Harness />);
`;
const server = await createServer({
  configFile: false,
  root,
  optimizeDeps: {
    include: [
      'react', 'react-dom/client', '@ui-sdk/react/agent', '@ui-sdk/react/button',
      '@ui-sdk/react/segmented-control', '@ui-sdk/react/switch',
    ],
  },
  server: { host: '127.0.0.1', port: 0, fs: { allow: [resolve('.')] } },
  plugins: [{
    name: 'ui-sdk-settings-audit',
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url !== '/__settings') return next();
        res.setHeader('content-type', 'text/html');
        res.end('<meta name="viewport" content="width=device-width,initial-scale=1">'
          + '<div id="root"></div><script type="module" src="/__settings_audit.tsx"></script>');
      });
    },
    resolveId(id) { if (id === '/__settings_audit.tsx') return resolve(root, '__settings_audit.tsx'); },
    load(id) { if (id === resolve(root, '__settings_audit.tsx')) return harness; },
  }],
});
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  browser = await chromium.launch();
  for (const width of [1280, 1920, 375]) for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(`http://127.0.0.1:${address.port}/__settings`);
    await page.waitForFunction(() => window.setAuditTheme);
    await page.evaluate(theme => window.setAuditTheme(theme), theme);
    for (const [section, title] of [['general', '通用'], ['notifications', '通知'], ['updates', '更新']]) {
      await page.evaluate(section => window.showSection(section), section);
      await page.getByRole('heading', { name: title, exact: true }).waitFor();
      if (section === 'general') await page.getByRole('button', { name: '生成配对码' }).waitFor();
      if (section === 'notifications') await page.getByRole('button', { name: '发送测试通知' }).waitFor();
      if (section === 'updates') await page.getByText('Dailybot 0.20261113.0', { exact: true }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      const path = `${baseline ? 'before' : 'after'}-${section}-${theme}-${width}.png`;
      await page.screenshot({ path: resolve(out, path) });
      report.screenshots.push(path);
      const overflow = await page.locator('.settings-dialog').evaluate(node => node.scrollWidth > node.clientWidth + 1);
      assert.equal(overflow, false, `${title} ${width} overflow`);
      if (!baseline) {
        const colors = await page.locator('.settings-card').first().evaluate(card => {
          const values = ['--text', '--text-3', '--accent-text', '--bg'].map(token => {
            const probe = document.createElement('span');
            probe.style.color = `var(${token})`;
            card.append(probe);
            const value = getComputedStyle(probe).color.match(/[\d.]+/g).slice(0, 3).map(Number);
            probe.remove();
            const channels = value.map(value => {
              const s = value / 255;
              return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
            });
            return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2];
          });
          return values.slice(0, 3).map(value => (Math.max(value, values[3]) + .05) / (Math.min(value, values[3]) + .05));
        });
        assert(colors.every(ratio => ratio >= 4.5), `${title} ${theme}: text contrast ${colors}`);
        report.contrast.push({ section, theme, width, textAndControlRatios: colors });
        for (const control of await page.locator('.settings-page [data-slot="button"], .settings-page [role="switch"], '
          + '.settings-page [role="radio"]').all()) {
          const box = await control.boundingBox();
          assert(box && box.height >= 44 && box.width >= 44, `Small control ${await control.textContent()}`);
        }
      }
    }
    if (!baseline && width === 1280 && theme === 'light') {
      await page.evaluate(() => window.showSection('general'));
      const light = page.getByRole('radio', { name: '浅色', exact: true });
      await light.focus();
      await page.keyboard.press('ArrowRight');
      assert.equal(await page.getByRole('radio', { name: '深色', exact: true }).getAttribute('aria-checked'), 'true');
      await page.keyboard.press('ArrowLeft');
      assert.equal(await light.getAttribute('aria-checked'), 'true');
      await page.keyboard.press('Tab');
      const toggle = page.getByRole('switch', { name: '显示隐藏与归档的助手' });
      assert(await toggle.evaluate(node => node === document.activeElement));
      await page.keyboard.press('Space');
      assert.equal(await toggle.getAttribute('aria-checked'), 'true');
      await page.keyboard.press('Space');
      assert.equal(await toggle.getAttribute('aria-checked'), 'false');
      const snapshot = await page.evaluate(() => window.settingsAgent.snapshot().filter(entry => !entry.offPage));
      for (const item of snapshot) assert(item.label, `Unnamed ${item.component}`);
      report.snapshot = snapshot;
      for (const label of ['主题', '显示隐藏与归档的助手', '生成配对码']) {
        assert(snapshot.some(entry => entry.label === label), `Agent missing ${label}`);
      }
      const darkChoice = snapshot.find(entry => entry.label === '主题').items.find(item => item.label === '深色');
      assert(darkChoice);
      const changed = await page.evaluate(value => window.settingsAgent.act({ steps: [
        { ref: '主题', action: 'setValue', args: [value] },
        { ref: '显示隐藏与归档的助手', action: 'setChecked', args: [true] },
      ] }), darkChoice.label);
      assert(changed.ok, changed.error?.message);
      assert.equal(await toggle.getAttribute('aria-checked'), 'true');
      assert.equal(await page.getByRole('radio', { name: '深色', exact: true }).getAttribute('aria-checked'), 'true');
      const denied = await page.evaluate(() => window.settingsAgent.act({ steps: [
        { ref: '生成配对码', action: 'press' },
      ] }));
      assert.equal(denied.ok, false);
      assert.deepEqual(await page.evaluate(() => window.writes), []);
      await page.evaluate(() => { window.slowInvite = true; });
      const inviteButton = page.getByRole('button', { name: '生成配对码' });
      await inviteButton.click();
      await page.waitForFunction(() => window.releaseInvite);
      assert.equal(await inviteButton.getAttribute('aria-busy'), 'true');
      assert(await inviteButton.evaluate(node => node === document.activeElement));
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => window.writes.filter(url => url === '/api/devices/invite').length), 1);
      await page.evaluate(() => window.releaseInvite());
      await page.getByRole('status').filter({ hasText: '合成配对失败' }).waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-slot="button"][aria-busy="true"]'));
      assert(await inviteButton.isEnabled());
      await page.evaluate(() => { window.agentApproved = true; });
      const approved = await page.evaluate(() => window.settingsAgent.act({ steps: [{ ref: '生成配对码', action: 'press' }] }));
      assert(approved.ok, approved.error?.message);
      await page.getByText('synthetic-pair-code', { exact: false }).waitFor();
      const secret = await page.evaluate(() => JSON.stringify(window.settingsAgent.snapshot()));
      assert(!secret.includes('synthetic-pair-code'));
      await page.getByRole('button', { name: '复制配对码' }).click();
      await page.getByRole('button', { name: '复制地址' }).click();
      assert.deepEqual(await page.evaluate(() => window.copied), ['synthetic-pair-code', 'http://example.invalid']);
      await page.evaluate(() => { window.agentApproved = false; window.showSection('notifications'); });
      const send = page.getByRole('button', { name: '发送测试通知' });
      await send.waitFor();
      const refusedNotification = await page.evaluate(() => window.settingsAgent.act({ steps: [
        { ref: '发送测试通知', action: 'press' },
      ] }));
      assert.equal(refusedNotification.ok, false);
      assert.equal(await page.evaluate(() => window.writes.filter(url => url === '/api/notifications/test').length), 0);
      await send.click();
      assert.equal(await send.getAttribute('aria-busy'), 'true');
      assert(await send.evaluate(node => node === document.activeElement));
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => window.writes.filter(url => url === '/api/notifications/test').length), 1);
      await page.evaluate(() => window.releaseNotification());
      await page.waitForFunction(() => !document.querySelector('[data-slot="button"][aria-busy="true"]'));
      await page.evaluate(() => window.showSection('updates'));
      await page.getByRole('link', { name: '打开更新设置', exact: true }).waitFor();
      const updateSnapshot = await page.evaluate(() => window.settingsAgent.snapshot().filter(entry => !entry.offPage));
      for (const item of updateSnapshot) assert(item.label, `Unnamed update control ${item.component}`);
      assert.deepEqual(updateSnapshot.map(entry => entry.label), ['检查更新', '打开更新设置']);
      const close = page.getByRole('button', { name: '关闭设置', exact: true });
      await close.click();
      await page.getByRole('button', { name: '打开设置', exact: true }).click();
      await page.getByRole('dialog').waitFor();
      await page.keyboard.press('Escape');
      assert(await page.getByRole('button', { name: '打开设置', exact: true }).evaluate(node => node === document.activeElement));
      report.keyboard = true;
      report.agent = true;
    }
    await context.close();
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  await server.close();
  await writeFile(resolve(out, 'verification.json'), JSON.stringify(report, null, 2));
}
