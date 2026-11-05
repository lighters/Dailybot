import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const evidence = { provider: 'synthetic fixture, no model calls', screenshots: [], metrics: [], errors: [] };
try {
  for (const width of [1280, 1920, 375]) {
    for (const colorScheme of ['light', 'dark']) {
      const ctx = await browser.newContext({
        viewport: { width, height: width === 375 ? 812 : 1000 }, colorScheme, reducedMotion: 'reduce',
      });
      try {
        const page = await ctx.newPage();
        page.on('pageerror', error => evidence.errors.push(error.message));
        if (width === 1920) await page.addInitScript(() => localStorage.setItem('dailybot.rail', 'expanded'));
        await page.goto(base);
        if (width === 375) await page.locator('.mobile-menu').click();
        await page.locator(`.group-item[aria-label^="打开群聊 项目周会群"]`).click();
        await page.locator('.page-card-open').waitFor();
        await page.locator('.messages').evaluate(node => { node.scrollTop = 0; });
        const refreshed = page.waitForResponse(response => response.url().endsWith(`/api/groups/${seed.group}/chat`));
        const changed = await fetch(`${base}/api/tasks/${seed.page.slice(4)}/deliverable`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ saved: true }),
        });
        assert(changed.ok);
        await (await refreshed).finished();
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert(await page.locator('.messages').evaluate(node => node.scrollTop) === 0,
          'Unchanged group message refresh must not move the reader');
        const before = await page.locator('.group-item').boundingBox();
        const railBefore = await page.locator('.sidebar').boundingBox();
        const markBefore = await page.locator('.group-item .group-mark').boundingBox();
        const card = await page.locator('.page-card').boundingBox();
        assert(Math.abs(card.width - (width === 375 ? 347 : 510)) < 2);
        const chatPath = resolve(out, `chat-${width}-${colorScheme}.png`);
        await page.screenshot({ path: chatPath, animations: 'disabled' });
        evidence.screenshots.push(chatPath);
        assert(await page.locator('.message-body').filter({ hasText: '你可以打开这份报告查看' }).count() === 1);
        assert(await page.locator('.page-card-preview .markdown-heading.level-2').count() === 7);
        await page.locator('.page-card-open').click();
        await page.locator('.page-stage').waitFor();
        const after = await page.locator('.group-item').boundingBox();
        const railAfter = await page.locator('.sidebar').boundingBox();
        const markAfter = await page.locator('.group-item .group-mark').boundingBox();
        assert(Math.abs(railBefore.width - railAfter.width) <= 1, 'Reading preserves rail width');
        assert(Math.abs(markBefore.width - markAfter.width) <= 1, 'Reading preserves group avatar width');
        assert(Math.abs(markBefore.height - markAfter.height) <= 1, 'Reading preserves group avatar height');
        assert(Math.abs(before.width - after.width) < 1 && Math.abs(before.height - after.height) < 1);
        assert(await page.locator('#chat-composer').count() === 1);
        assert(await page.locator('.page-companion').isVisible());
        assert(await page.locator('.page-side-contents a').count() === 7);
        const stagePath = resolve(out, `stage-${width}-${colorScheme}.png`);
        await page.screenshot({ path: stagePath, animations: 'disabled' });
        evidence.screenshots.push(stagePath);
        if (width === 375) {
          // The compact reading layout hides the side contents; its headings remain scrollable.
          await page.locator('.page-document .markdown-heading', { hasText: '下周行动' }).focus();
        } else await page.locator('.page-side-contents a').filter({ hasText: '下周行动' }).click();
        assert(await page.evaluate(() => document.activeElement?.textContent === '下周行动'));
        const table = await page.locator('.page-document .markdown-table-scroll').evaluate(node => ({
          width: node.clientWidth, scroll: node.scrollWidth,
          head: getComputedStyle(node.querySelector('th')).backgroundColor,
        }));
        assert(table.scroll <= table.width + 1, 'Short three-column action table must fit on mobile');
        evidence.metrics.push({ width, colorScheme, card, before, after, table });
        await page.locator('.page-share-trigger').click();
        const share = resolve(out, `share-${width}-${colorScheme}.png`);
        await page.screenshot({ path: share, animations: 'disabled' });
        evidence.screenshots.push(share);
        await page.keyboard.press('Escape');
        assert(await page.locator('.page-stage').count() === 1);
        await page.keyboard.press('Escape');
        await page.locator('.page-stage').waitFor({ state: 'detached' });
        assert(await page.locator('#chat-composer').count() === 1);
      } finally { await ctx.close(); }
    }
  }
  assert.deepEqual(evidence.errors, []);
} catch (error) {
  evidence.failure = error.stack;
  process.exitCode = 1;
} finally {
  await browser.close();
  await writeFile(resolve(out, 'page-parity.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
}
