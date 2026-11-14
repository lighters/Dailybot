import { createRequire } from 'node:module';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const { _electron } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const executablePath = process.env.DAILYBOT_E2E_ELECTRON;
if (!executablePath) throw new Error('Set DAILYBOT_E2E_ELECTRON to the verified project-pinned Electron binary');
const profile = await mkdtemp(join(tmpdir(), 'dailybot-workspace-native-profile-'));
const env = { ...process.env, DAILYBOT_UI_ACCEPTANCE_PROFILE: profile };
delete env.ELECTRON_RUN_AS_NODE;
const application = await _electron.launch({ executablePath, args: [resolve('scripts/e2e/workspace-native.cjs')], env });
const out = process.argv[2];
const report = { rendererOnly: true, installed: false, temporaryProfile: true, states: [] };
try {
  const page = await application.firstWindow();
  const base = process.env.DAILYBOT_E2E_BASE;
  if (base) {
    await page.waitForURL(url => url.href.startsWith(base));
  }
  await page.locator('.bot-heading').waitFor();
  await page.addStyleTag({ content: '*{animation:none!important;transition:none!important}' });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.shell), 'desktop');
  for (const section of ['chat', 'models', 'general', 'permissions', 'updates']) {
    if (section !== 'chat') await page.evaluate(section => { location.hash = `#settings/${section}`; }, section);
    if (section !== 'chat') await page.locator('#settings-section-title').waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `native-${section}-1280.png`), animations: 'disabled' });
    const metrics = await page.evaluate(() => ({
      width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
      overflow: document.documentElement.scrollWidth > innerWidth,
    }));
    assert.equal(metrics.width, 1280);
    assert.equal(metrics.overflow, false);
    // macOS Retina retains its native DPR. Pair native captures at the recorded DPR, never rescale to fake parity.
    report.states.push({ section, ...metrics });
    if (section === 'chat') {
      await page.locator('.bot-heading').click();
      await page.locator('.side-panel .panel-title', { hasText: '助手详情' }).waitFor();
      await page.locator('[aria-label="关闭面板"]').click();
    }
  }
} finally {
  await writeFile(join(out, 'workspace-native.json'), JSON.stringify(report, null, 2));
  await application.close();
}
