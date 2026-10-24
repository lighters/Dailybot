import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// On a phone (≤800px) the message toolbar takes room only once shown. Design.md 消息动作: it shows when the message
// itself is tapped or a toolbar button has focus, never because a control below the reply (保存为成果, a card) took
// focus, so that control's first tap lands on it. Usage: node e2e-phone-first-tap.mjs '<seed json>' <out dir>.
// Exits 1 when a rule fails.
const seed = JSON.parse(process.argv[2]);
const outDir = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261024';
const run = Date.now().toString(36);
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, checks: [] };
const check = (name, ok, detail) => report.checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
const shot = (page, name) => page.screenshot({ path: join(outDir, `phone-first-tap-${name}-${stamp}.png`) });

const ctx = await browser.newContext({
  viewport: { width: 375, height: 812 }, colorScheme: 'light', deviceScaleFactor: 1, hasTouch: true, isMobile: true,
});
const page = await ctx.newPage();
page.on('pageerror', e => check('page-error', false, String(e)));
await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
await page.goto(base);
await page.waitForSelector('.bot-item', { state: 'attached' });
await page.locator('.mobile-menu').click();
await page.locator('.bot-item[aria-label^="打开 会议助手"]').click();
await page.waitForSelector('.chat-header');

// A short reply that is not a result candidate keeps its 保存为成果 button; the token keeps earlier runs apart.
await page.fill('#chat-composer', `合成检查 ${run}：一句话回复就好`);
await page.locator('.composer-bottom > button').click();
const fresh = page.locator('.message.assistant', { has: page.locator('.result-save-action button', { hasText: '保存为成果' }) }).last();
await fresh.waitFor({ timeout: 30_000 });
// Pinned by id: once saved, the button is gone and a "has button" locator would drift to an older reply.
const reply = page.locator(`#${await fresh.getAttribute('id')}`);
await reply.scrollIntoViewIfNeeded();
await page.waitForTimeout(300);

const toolbar = () => reply.evaluate(el => {
  const bar = el.querySelector('.message-actions');
  const box = bar.getBoundingClientRect();
  return { opacity: getComputedStyle(bar).opacity, height: box.height };
});
const save = reply.locator('.result-save-action button', { hasText: '保存为成果' });
const before = await save.boundingBox();
await shot(page, 'before');
await save.tap();
await page.waitForTimeout(300);
const bar = await toolbar();
check('toolbar-stays-collapsed-when-save-tapped', bar.opacity === '0' && bar.height === 0, bar);
// One tap saves: the reply becomes a result card (or the row says it is saved) without a second tap.
const isSaved = () => reply.evaluate(el => el.classList.contains('with-result') || /已保存/.test(el.textContent ?? ''));
let saved = false;
for (let i = 0; i < 40 && !saved; i += 1) {
  saved = await isSaved();
  if (!saved) await page.waitForTimeout(250);
}
check('first-tap-saves', saved, { before });
// The host agrees: the reply's task has a saved result.
const taskId = (await reply.getAttribute('id')).replace(/^task-message-(.+)-assistant$/, '$1');
const details = await (await fetch(`${base}/api/bots/${seed.meeting}/details`)).json();
const stored = (details.deliverables ?? []).find(d => d.taskId === taskId);
check('host-has-saved-result', stored && !stored.excluded, stored);
await shot(page, 'after');
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('phone-no-horizontal-scroll', overflow === 0, overflow);

// Tapping the bubble itself still shows the toolbar below it.
await reply.locator('.message-body').tap();
await page.waitForTimeout(300);
const tapped = await toolbar();
check('bubble-tap-shows-toolbar', tapped.opacity === '1' && tapped.height > 0, tapped);
await shot(page, 'toolbar');

await ctx.close();
await browser.close();
const failures = report.checks.filter(c => !c.ok);
writeFileSync(join(outDir, `phone-first-tap-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(failures.length ? failures : { ok: true, checks: report.checks.length }, null, 2));
process.exit(failures.length ? 1 : 0);
