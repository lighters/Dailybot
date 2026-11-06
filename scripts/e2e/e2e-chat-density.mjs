import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { synthetic: true, measurements: [], failures: [] };
try {
  for (const width of [1280, 1920, 375]) for (const desktop of [false, true]) {
    const page = await browser.newPage({ viewport: { width, height: width === 1920 ? 1080 : 900 }, reducedMotion: 'reduce' });
    await page.goto(`${base}/${desktop ? '?shell=desktop' : ''}`);
    const answer = page.locator(`#task-message-${seed.task}-assistant`);
    await answer.waitFor();
    await page.locator('.messages').evaluate(node => { node.scrollTop = node.scrollHeight; });
    const metrics = await page.evaluate(task => {
      const rect = selector => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
      };
      const messages = document.querySelector('.messages');
      const body = document.querySelector(`#task-message-${task}-assistant .message-body`);
      const style = getComputedStyle(messages);
      return { viewport: rect('.messages'), header: rect('.chat-header'), composer: rect('.composer'),
        contentLeft: messages.getBoundingClientRect().x + Number.parseFloat(style.paddingLeft),
        contentRight: messages.getBoundingClientRect().right - Number.parseFloat(style.paddingRight),
        fontSize: getComputedStyle(body).fontSize, lineHeight: getComputedStyle(body).lineHeight,
        bodyWidth: body.getBoundingClientRect().width, overflow: document.documentElement.scrollWidth > innerWidth };
    }, seed.task);
    report.measurements.push({ width, desktop, ...metrics });
    await page.screenshot({ path: join(out, `chat-density-${width}-${desktop ? 'client' : 'web'}.png`) });
    if (metrics.viewport.y > 1) report.failures.push(`${width}/${desktop}: header still consumes the reading viewport`);
    if (metrics.header.height > 64) report.failures.push(`${width}/${desktop}: oversized header`);
    if (metrics.fontSize !== '16px') report.failures.push(`${width}/${desktop}: small body type ${metrics.fontSize}`);
    if (Math.abs(metrics.contentLeft - metrics.composer.x) > 1) report.failures.push(`${width}/${desktop}: left edge drift`);
    if (Math.abs(metrics.contentRight - metrics.composer.right) > 1) report.failures.push(`${width}/${desktop}: right edge drift`);
    if (metrics.overflow) report.failures.push(`${width}/${desktop}: horizontal overflow`);
    if (width === 375) {
      const input = page.locator('#chat-composer');
      await input.evaluate(node => { node.placeholder = `给${'很长的合成助手名称'.repeat(6)}交代一件事…`; });
      const placeholder = await input.evaluate(node => ({
        whiteSpace: getComputedStyle(node).whiteSpace, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
      }));
      assert.equal(placeholder.whiteSpace, 'nowrap', 'an empty long-name placeholder remains one line');
      assert.ok(placeholder.scrollHeight <= placeholder.clientHeight, 'placeholder cannot clip a second line');
      await page.screenshot({ path: join(out, `chat-density-long-placeholder-${desktop ? 'client' : 'web'}.png`) });
      await input.fill('第一行资料\n第二行资料');
      assert.equal(await input.evaluate(node => getComputedStyle(node).whiteSpace), 'pre-wrap', 'typed drafts still wrap');
      await input.fill('');
    }
    await answer.scrollIntoViewIfNeeded();
    await page.locator('.bot-heading').click();
    await page.locator('.side-panel').waitFor();
    await page.locator('.side-panel .panel-profile').waitFor();
    assert.equal(await page.locator('.side-panel .panel-title').innerText(), '助手详情');
    if (width > 800) {
      const header = await page.locator('.chat-header').boundingBox();
      const panel = await page.locator('.side-panel').boundingBox();
      assert.ok(header.x + header.width <= panel.x + 1, 'floating identity stays in the chat column');
      assert.equal((await page.locator('.messages').boundingBox()).y, 0);
    } else assert.equal(await page.locator('.chat-header').isVisible(), false, 'phone panel hides the floating identity');
    await page.screenshot({ path: join(out, `chat-density-panel-${width}-${desktop ? 'client' : 'web'}.png`) });
    await page.locator('[aria-label="关闭面板"]').click();
    const target = page.locator(`#task-message-${seed.task}-user`);
    await target.evaluate(node => { node.scrollIntoView({ block: 'start', behavior: 'instant' }); node.focus(); });
    assert.ok((await target.boundingBox()).y >= 64, 'jump target stays below the floating identity');
    await page.close();
  }
  assert.deepEqual(report.failures, []);
} finally {
  writeFileSync(join(out, 'chat-density.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
