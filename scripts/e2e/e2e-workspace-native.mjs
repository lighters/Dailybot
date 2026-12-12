import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { nativeWindow } from './native-window.mjs';

const out = process.argv[2];
const report = { rendererOnly: true, installed: false, temporaryProfile: true, states: [] };
await nativeWindow(async page => {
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
});
await writeFile(join(out, 'workspace-native.json'), JSON.stringify(report, null, 2));
