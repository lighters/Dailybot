import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// seed.mts + seed-responsibility.mts, real isolated HTTP host; only the unavailable read is intercepted.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = [];
async function request(path, payload) {
  const response = await fetch(`${base}${path}`, payload ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  } : undefined);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}
try {
  for (const width of [1280, 1920, 375]) {
    const context = await browser.newContext({ viewport: { width, height: width === 1920 ? 1080 : 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.waitForSelector('.bot-heading');
    if (width === 375) await page.locator('.mobile-menu').click();
    await page.locator(`[data-bot-id="${seed.botId}"]`).click();
    await page.waitForFunction(() => document.querySelector('.bot-heading')?.textContent.includes('责任摘要验收'));
    await page.locator('.bot-heading').focus();
    await page.keyboard.press('Enter');
    const summary = page.locator('.responsibility-summary');
    await summary.getByText('最近一次核对没有完成（合成）', { exact: true }).waitFor();
    const facts = await request(`/api/bots/${seed.botId}/details`);
    const text = await summary.innerText();
    const recent = (await summary.locator('.panel-row').nth(2).innerText()).replace(/\s+/gu, ' ');
    if (!facts.responsibility.latestTask.waiting || !recent.includes('执行失败 · 需要你处理')) {
      throw new Error(`pending hides task outcome ${width}`);
    }
    const readOnly = await summary.locator('button,a,input,select,textarea,[tabindex]').count() === 0;
    const layout = await page.evaluate(() => {
      const section = document.querySelector('.responsibility-summary');
      return {
        pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        summaryOverflow: section.scrollWidth - section.clientWidth,
        panels: document.querySelectorAll('.side-panel').length,
      };
    });
    await page.screenshot({ path: `${out}/responsibility-${width}.png` });
    if (!readOnly || layout.pageOverflow > 0 || layout.summaryOverflow > 0 || layout.panels !== 1
      || !text.includes('执行失败') || !text.includes('已暂停') || !text.includes('模拟结果')
      || !text.includes(`${facts.responsibility.pendingCount} 件待处理`)
      || !text.includes(facts.responsibility.unseenCount
        ? `${facts.responsibility.unseenCount} 条未查看的计划结果` : '没有未查看的计划结果')) throw new Error(`facts/layout ${width}`);
    await page.keyboard.press('Escape');
    const focusReturned = await page.locator('.bot-heading').evaluate(el => document.activeElement === el);
    if (!focusReturned) throw new Error(`focus return ${width}`);
    await page.keyboard.press('Enter');
    await summary.getByText('最近一次核对没有完成（合成）', { exact: true }).waitFor();
    // Fail a real refresh after facts are visible. A routine event requests the existing details URL.
    const detailsUrl = `**/api/bots/${seed.botId}/details`;
    await page.route(detailsUrl, route => route.abort('connectionfailed'));
    await request(`/api/bots/${seed.botId}/routines/${seed.planId}/state`, { paused: true });
    await summary.getByText('暂时无法读取宿主状态', { exact: false }).waitFor();
    const unavailable = await summary.innerText();
    if (/执行失败|已回复|最近保存/u.test(unavailable)) throw new Error(`stale summary ${width}`);
    if (!(await page.locator('.details-error').innerText()).includes('请检查宿主连接')) {
      throw new Error(`read error copy ${width}`);
    }
    await page.screenshot({ path: `${out}/responsibility-unavailable-${width}.png` });
    await page.unroute(detailsUrl);
    await request(`/api/bots/${seed.botId}/routines/${seed.planId}/state`, { paused: false });
    await summary.getByText('最近一次核对没有完成（合成）', { exact: true }).waitFor();
    if (width === 375) {
      await page.getByRole('button', { name: '关闭面板', exact: true }).click();
      await page.locator('.mobile-menu').click();
    }
    await page.locator(`[data-bot-id="${seed.emptyId}"]`).click();
    await page.waitForFunction(() => document.querySelector('.bot-heading')?.textContent.includes('摘要空态验收'));
    if (await page.locator('.side-panel').count() === 0) await page.locator('.bot-heading').click();
    await summary.getByText('还没有持续目标或计划。', { exact: true }).waitFor();
    await page.screenshot({ path: `${out}/responsibility-empty-${width}.png` });
    if (errors.length) throw new Error(errors.join('\n'));
    results.push({ width, ...layout, readOnly, focusReturned, factsMatch: true, staleSummaryHidden: true, empty: true });
    await context.close();
  }
  console.log(JSON.stringify({ results }));
  writeFileSync(`${out}/responsibility-e2e.json`, `${JSON.stringify({ results }, null, 2)}\n`);
} finally {
  await browser.close();
}
