import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const { _electron } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const executablePath = process.env.DAILYBOT_E2E_ELECTRON;
const base = process.env.DAILYBOT_E2E_BASE;
if (!executablePath) throw new Error('Set DAILYBOT_E2E_ELECTRON to the verified project-pinned Electron binary');
assert(base && new URL(base).hostname === '127.0.0.1', 'Native acceptance requires an isolated E2E host');

/** Use the hidden renderer harness only. Do not start the service manager, installer or the user's app. */
export async function nativeWindow(run) {
  const profile = await mkdtemp(join(tmpdir(), 'dailybot-workspace-native-profile-'));
  const env = { ...process.env, DAILYBOT_UI_ACCEPTANCE_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const application = await _electron.launch({ executablePath, args: [resolve('scripts/e2e/workspace-native.cjs')], env });
    try {
      const page = await application.firstWindow();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.waitForURL(url => url.origin === new URL(base).origin);
      await page.locator('.bot-heading').waitFor();
      await page.addStyleTag({ content: '*{animation:none!important;transition:none!important}' });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.shell), 'desktop');
      await run(page);
      assert.deepEqual(errors, []);
    } finally {
      await application.close();
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}
