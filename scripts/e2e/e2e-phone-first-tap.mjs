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
const admission = page.waitForResponse(response => new URL(response.url()).pathname === `/api/bots/${seed.meeting}/messages`
  && response.request().method() === 'POST');
await page.locator('.composer-bottom > button').click();
const accepted = await admission;
if (accepted.status() !== 202) throw new Error(`Expected real message admission202, got ${accepted.status()}`);
const admittedTaskId = (await accepted.json()).taskId;
const reply = page.locator(`#task-message-${admittedTaskId}-assistant`);
await reply.locator('.result-save-action button', { hasText: '保存为成果' }).waitFor({ timeout: 30_000 });
check('new-reply-is-the-admitted-task', Boolean(admittedTaskId), admittedTaskId);
await reply.scrollIntoViewIfNeeded();
await page.waitForTimeout(300);

const toolbar = () => reply.evaluate(el => {
  const bar = el.querySelector('.message-actions');
  const box = bar.getBoundingClientRect();
  return { opacity: getComputedStyle(bar).opacity, height: box.height };
});
// Tap ordinary text, not a focusable table scroller. Ordinary replies expose message actions;
// a saved reply becomes a Page card instead of a bubble.
await reply.locator('.message-body p').first().tap();
await page.waitForTimeout(300);
const tapped = await toolbar();
const tappedFocus = await reply.evaluate(el => ({
  messageFocused: document.activeElement === el,
  activeTag: document.activeElement?.tagName,
  activeClass: document.activeElement?.className,
}));
check('bubble-tap-shows-toolbar', tapped.opacity === '1' && tapped.height > 0, { ...tapped, ...tappedFocus });
await shot(page, 'toolbar');
await page.locator('#chat-composer').tap();
await page.waitForTimeout(300);
const collapsed = await toolbar();
check('toolbar-collapses-before-first-save-tap', collapsed.opacity === '0' && collapsed.height === 0, collapsed);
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
check('host-has-saved-result', stored && !stored.excluded && taskId === admittedTaskId, stored);
const actualTask = await (await fetch(`${base}/api/tasks/${admittedTaskId}`)).json();
check('actual-new-task-succeeded', actualTask.status === 'succeeded' && actualTask.prompt.includes(run), actualTask.status);
await shot(page, 'after');
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('phone-no-horizontal-scroll', overflow === 0, overflow);


await ctx.close();
await browser.close();
const failures = report.checks.filter(c => !c.ok);
writeFileSync(join(outDir, `phone-first-tap-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(failures.length ? failures : { ok: true, checks: report.checks.length }, null, 2));
process.exit(failures.length ? 1 : 0);
