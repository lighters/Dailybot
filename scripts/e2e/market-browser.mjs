import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = process.argv[2];
export const base = process.env.DAILYBOT_E2E_BASE;
assert(out && base && new URL(base).hostname === '127.0.0.1', 'Run with the isolated E2E runner');
mkdirSync(out, { recursive: true });

export async function api(path, method = 'GET', body) {
  const response = await fetch(base + path, {
    method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  assert(response.ok, `${method} ${path}: HTTP ${response.status}`);
  return response.json();
}

export const button = (where, name) => where.getByRole('button', { name, exact: typeof name === 'string' });
export const row = (page, app) => page.locator(`[data-market-app="${app}"]`);

export async function checkFirstScreen(page) {
  const welcome = page.locator('.welcome-onboarding');
  await welcome.waitFor();
  const clipped = await welcome.evaluate(async node => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const area = node.closest('.messages').getBoundingClientRect();
    const targets = node.querySelectorAll('.avatar, h1, .welcome-onboarding-actions button, .work-prepare button, .welcome-sources button');
    return [...targets].filter(el => el.checkVisibility()).flatMap(el => {
      const box = el.getBoundingClientRect();
      return box.top >= area.top - 1 && box.bottom <= area.bottom + 1 ? []
        : [{ name: el.innerText || el.className, top: box.top - area.top, bottom: box.bottom - area.bottom }];
    });
  });
  assert.deepEqual(clipped, [], 'Scroll to the newest message only when there are messages');
}

/** Complete the fake CLI's pending scan in this run's temporary host only. */
export function confirmFixtureScan() {
  const dir = realpathSync(process.env.DAILYBOT_E2E_DATA_DIR);
  assert.equal(dirname(dir), realpathSync(tmpdir()));
  assert(basename(dir).startsWith('dailybot-e2e-'));
  const generations = join(dir, 'connector-state', 'wecom', 'generations');
  const waiting = readdirSync(generations).map(id => join(generations, id)).filter(path => existsSync(join(path, 'login-qr.png')));
  assert.equal(waiting.length, 1);
  writeFileSync(join(waiting[0], 'auth', 'scanned'), '');
}
export async function closeSettings(page) {
  await page.locator('.settings-close').click();
  await page.locator('.settings-close').waitFor({ state: 'hidden' });
}

export async function market(page) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator('.rail-market').click();
  await page.locator('[data-connector-edit]').first().waitFor();
}

export async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(out, name + '.png') });
  const overflow = await page.evaluate(() => {
    const containers = [document.documentElement, ...document.querySelectorAll(
      '.work-preview,.settings-pane,.plugin-market,.market-skills,.connector-form,.connector-picker,' +
        '.app-source-chip,.composer-sources,.plan-app,.routine-receipt,.details-form,.market-link-target,.work-link-hint,' +
        '.issue-watch-field,.issue-check,.app-read-timeline,.app-read-link,.market-task,.work-prepare,.market-skill-footer,' +
        '.material-dialog,.material-source,.material-preview'
    )];
    return containers.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName);
  });
  assert.deepEqual(overflow, [], `${name}: horizontal overflow`);
}

export async function runBrowser(cases, { touch = false } = {}) {
  const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
  try {
    for (const [name, width, height, colorScheme, run] of cases) {
      const context = await browser.newContext({
        viewport: { width, height }, reducedMotion: 'reduce', colorScheme, hasTouch: touch, isMobile: touch,
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(8000);
      try {
        await page.goto(base);
        await page.locator('#chat-composer:enabled').waitFor();
        await run(page, name);
        assert.deepEqual(errors, []);
        console.log(`✓ ${name} ${width}×${height} ${colorScheme}`);
      } catch (error) {
        await page.screenshot({ path: join(out, `${name}-failed.png`) }).catch(() => {});
        throw error;
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}
