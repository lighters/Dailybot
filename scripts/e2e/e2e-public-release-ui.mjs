import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const baselineRef = process.env.DAILYBOT_PUBLIC_RELEASE_BASELINE;
const baseline = baselineRef ? await mkdtemp(join(tmpdir(), 'dailybot-public-ui-baseline-')) : null;
const ui = resolve('desktop/electron/ui');
if (baseline) {
  for (const file of ['settings.html', 'settings.js', 'tokens.css']) {
    await writeFile(join(baseline, file), execFileSync('git', ['show', `${baselineRef}:desktop/electron/ui/${file}`]));
  }
}
const report = { synthetic: true, mockShell: true, checks: [], errors: [] };
const browser = await chromium.launch();
try {
  for (const width of [1280, 1920, 375]) {
    for (const theme of ['light', 'dark']) {
      for (const mode of baseline ? ['before', 'after'] : ['after']) {
        const page = await browser.newPage({
          viewport: { width, height: width === 375 ? 812 : 900 }, colorScheme: theme, reducedMotion: 'reduce',
        });
        page.on('pageerror', error => report.errors.push(error.message));
        await page.addInitScript(() => {
          window.openedDownload = false;
          window.dailybotShell = { async invoke(command) {
            if (command === 'token_configured') return false;
            if (command === 'update_channel') {
              if (window.failRead) throw new Error('synthetic read failure');
              return { version: '0.20261113.1' };
            }
            if (command === 'open_download') {
              if (window.failOpen) throw new Error('synthetic open failure');
              window.openedDownload = true;
              return null;
            }
            throw new Error('unexpected command');
          } };
        });
        await page.goto(pathToFileURL(join(mode === 'before' ? baseline : ui, 'settings.html')).href);
        await page.locator('#state', { hasText: mode === 'before' ? '未设置' : '0.20261113.1' }).waitFor();
        await page.screenshot({ path: join(out, `${mode}-${theme}-${width}.png`) });
        if (mode === 'after') {
          assert.equal(await page.locator('input,form').count(), 0);
          assert.equal(await page.locator('button').count(), 1);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
          const download = page.getByRole('button', { name: '下载安装包', exact: true });
          const rect = await download.boundingBox();
          assert(rect && rect.height >= 44 && rect.y + rect.height <= (width === 375 ? 812 : 900));
          await page.keyboard.press('Tab');
          await page.keyboard.press('Enter');
          assert.equal(await page.evaluate(() => window.openedDownload), true);
          await page.evaluate(() => { window.failOpen = true; });
          await download.click();
          await page.getByText('无法打开下载页，请稍后重试', { exact: true }).waitFor();
          assert.equal(await download.isEnabled(), true);
          report.checks.push(`${width}/${theme}: no credential form, one download action, keyboard, 44px and open failure`);
        }
        await page.close();
      }
    }
  }
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await page.addInitScript(() => { window.dailybotShell = { invoke: async () => { throw new Error('synthetic read failure'); } }; });
  await page.goto(pathToFileURL(join(ui, 'settings.html')).href);
  await page.getByText('无法读取版本，请关闭后重试', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '下载安装包', exact: true }).isDisabled(), true);
  await page.screenshot({ path: join(out, 'read-failure-375.png') });
  report.checks.push('a failed channel read remains unavailable and cannot present an executable download action');
  assert.deepEqual(report.errors, []);
} finally {
  await browser.close();
  if (baseline) await rm(baseline, { recursive: true, force: true });
  await writeFile(join(out, 'public-release-ui.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
