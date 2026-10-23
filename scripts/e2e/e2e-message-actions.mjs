import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R1-11 message actions on the real app (Design.md 消息动作): the toolbar beside a bubble on hover (desktop) and
// below it after a tap (phone); 表情回应, 回复 with the quote in the composer and in the sent bubble, 更多 with copy
// and recall. Usage: node e2e-message-actions.mjs '<seed json>' <out dir>. Exits 1 when a rule fails.
const seed = JSON.parse(process.argv[2]);
const outDir = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261021';
// A per-run token in the sent texts keeps the waits from matching messages an earlier run left in the same chat.
const run = Date.now().toString(36);
const ASK = `合成检查 ${run}：帮我列一下会议议程`;
const FOLLOW_UP = `合成检查 ${run}：把第二项换成预算`;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, checks: [] };
const check = (name, ok, detail) => report.checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
const shot = (page, name) => page.screenshot({ path: join(outDir, `message-actions-${name}-${stamp}.png`) });
const chat = async () => (await fetch(`${base}/api/bots/${seed.meeting}/chat`)).json();

async function open(viewport, extra = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1, ...extra });
  const page = await ctx.newPage();
  page.on('pageerror', e => check('page-error', false, String(e)));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.waitForSelector('.bot-item', { state: 'attached' });
  if (viewport.width <= 800) await page.locator('.mobile-menu').click();
  await page.locator('.bot-item[aria-label^="打开 会议助手"]').click();
  await page.waitForSelector('.chat-header');
  await page.waitForTimeout(300);
  return page;
}

/** Where the toolbar is relative to its bubble, and whether it is visible, after the given interaction. */
async function toolbar(page, article) {
  await page.waitForTimeout(300);
  return article.evaluate(el => {
    const bubble = el.querySelector('.message-body').getBoundingClientRect();
    const bar = el.querySelector('.message-actions');
    const box = bar.getBoundingClientRect();
    return {
      opacity: getComputedStyle(bar).opacity,
      rightOfBubble: box.left >= bubble.right - 1,
      leftOfBubble: box.right <= bubble.left + 1,
      belowBubble: box.top >= bubble.bottom - 1,
      height: box.height,
    };
  });
}

async function send(page, text) {
  await page.fill('#chat-composer', text);
  await page.locator('.composer-bottom > button').click();
}

// --- Desktop 1280: hover, react, reply with a quote, copy from 更多, keyboard ---
const desktop = await open({ width: 1280, height: 720 }, { permissions: ['clipboard-read', 'clipboard-write'] });
await send(desktop, ASK);
await desktop.waitForSelector(`.message.assistant:not(.streaming-message):has-text("${ASK}")`);
const reply = desktop.locator(`.message.assistant:not(.streaming-message):has-text("${ASK}")`).last();
await reply.locator('.message-body').hover();
const hovered = await toolbar(desktop, reply);
check('desktop-toolbar-right-of-reply-on-hover', hovered.opacity === '1' && hovered.rightOfBubble, hovered);
await shot(desktop, 'hover-desktop');
const own = desktop.locator('.message.user').last();
await own.locator('.message-body').hover();
const ownHovered = await toolbar(desktop, own);
check('desktop-toolbar-left-of-own-message', ownHovered.opacity === '1' && ownHovered.leftOfBubble, ownHovered);

await reply.locator('.message-body').hover();
await reply.getByRole('button', { name: '表情回应' }).click();
await desktop.waitForTimeout(250);
await shot(desktop, 'reaction-menu-desktop');
await reply.getByRole('menuitemradio', { name: '👍' }).click();
await desktop.waitForSelector('.message.assistant .message-reaction:has-text("👍")');
const replyId = (await chat()).messages.findLast(m => m.role === 'assistant').id;
check('reaction-saved', (await chat()).messages.find(m => m.id === replyId)?.reaction === '👍');
await reply.locator('.message-body').hover();
await shot(desktop, 'reaction-desktop');

await reply.getByRole('button', { name: '回复这条消息' }).click();
await desktop.waitForSelector('.composer-quote');
check('composer-quote-names-author', (await desktop.locator('.composer-quote').innerText()).includes('回复 会议助手'));
check('composer-focused-after-reply', await desktop.evaluate(() => document.activeElement?.id === 'chat-composer'));
await shot(desktop, 'reply-composer-desktop');
await send(desktop, FOLLOW_UP);
await desktop.waitForSelector(`.message.user:has-text("${FOLLOW_UP}") .message-quote`);
await desktop.waitForSelector(`.message.assistant:not(.streaming-message):has-text("${FOLLOW_UP}"):has-text("你引用了")`);
await desktop.waitForTimeout(300);
const quoted = (await chat()).tasks.find(t => t.prompt === FOLLOW_UP);
const frozen = quoted?.quote?.messageId === replyId && quoted.quote.content.includes(ASK);
check('quote-frozen-on-task', frozen, quoted?.quote);
check('composer-quote-cleared-after-send', (await desktop.locator('.composer-quote').count()) === 0);
await desktop.locator('.message.user').last().locator('.message-body').hover();
await shot(desktop, 'reply-sent-desktop');

const sent = desktop.locator('.message.user').last();
await sent.locator('.message-body').hover();
await sent.getByRole('button', { name: '更多操作' }).click();
await desktop.waitForTimeout(250);
const ownItems = await sent.locator('.more-menu button:visible').allInnerTexts();
check('more-menu-of-own-message-has-copy-and-recall', ownItems.join() === '复制,撤回', ownItems);
await shot(desktop, 'more-menu-desktop');
await sent.getByRole('menuitem', { name: '复制这条消息' }).click();
await desktop.waitForSelector('.copy-feedback:has-text("已复制")');
check('copied-text', (await desktop.evaluate(() => navigator.clipboard.readText())) === FOLLOW_UP);
await reply.locator('.message-body').hover();
await reply.getByRole('button', { name: '更多操作' }).click();
await desktop.waitForTimeout(250);
const replyItems = await reply.locator('.more-menu button:visible').allInnerTexts();
check('more-menu-of-reply-has-only-copy', replyItems.join() === '复制', replyItems);
await desktop.keyboard.press('Escape');

// Keyboard: focusing a toolbar button shows the toolbar; Enter opens the menu on its first item; Escape returns focus.
await desktop.locator('#chat-composer').focus();
await reply.getByRole('button', { name: '更多操作' }).focus();
const focused = await toolbar(desktop, reply);
check('keyboard-focus-shows-toolbar', focused.opacity === '1', focused);
const activeLabel = () => desktop.evaluate(() => document.activeElement?.getAttribute('aria-label'));
await desktop.keyboard.press('Enter');
await desktop.waitForTimeout(200);
check('enter-opens-menu-on-first-item', (await activeLabel()) === '复制这条消息');
await desktop.keyboard.press('Escape');
await desktop.waitForTimeout(200);
check('escape-returns-focus-to-opener', (await activeLabel()) === '更多操作');
check('escape-hides-menu', (await reply.locator('.more-menu:visible').count()) === 0);
// The emoji menu is a menu of menuitemradio items: the first emoji takes focus, arrows move, Escape goes back to 表情.
const activeText = () => desktop.evaluate(() => document.activeElement?.textContent);
const emojis = await reply.getByRole('menuitemradio', { includeHidden: true }).allTextContents();
await reply.getByRole('button', { name: '表情回应' }).focus();
await desktop.keyboard.press('Enter');
await desktop.waitForTimeout(200);
const firstEmoji = await activeText();
await desktop.keyboard.press('ArrowDown');
const secondEmoji = await activeText();
await desktop.keyboard.press('ArrowUp');
await desktop.keyboard.press('ArrowUp');
const lastEmoji = await activeText();
await desktop.keyboard.press('Escape');
await desktop.waitForTimeout(200);
const backToReact = await activeLabel();
check('emoji-menu-keyboard', firstEmoji === emojis[0] && secondEmoji === emojis[1] && lastEmoji === emojis.at(-1)
  && backToReact === '表情回应', { emojis, firstEmoji, secondEmoji, lastEmoji, backToReact });
report.desktopHorizontalScroll = await desktop.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('desktop-no-horizontal-scroll', report.desktopHorizontalScroll === 0);
await desktop.context().close();

// --- Wide 1920: the same chat, toolbar beside the reply ---
const wide = await open({ width: 1920, height: 1000 });
const wideReply = wide.locator('.message.assistant').last();
await wideReply.locator('.message-body').hover();
const wideHovered = await toolbar(wide, wideReply);
check('wide-toolbar-right-of-reply-on-hover', wideHovered.opacity === '1' && wideHovered.rightOfBubble, wideHovered);
await shot(wide, 'hover-wide');
await wide.context().close();

// --- Phone 375: tap shows the toolbar below the bubble; react, reply ---
const phone = await open({ width: 375, height: 812 }, { hasTouch: true, isMobile: true });
const phoneReply = phone.locator('.message.assistant').last();
await phoneReply.scrollIntoViewIfNeeded();
const before = await toolbar(phone, phoneReply);
check('phone-toolbar-hidden-before-tap', before.opacity === '0', before);
// No empty row under every bubble on a phone: the toolbar takes room only once a tap shows it.
check('phone-toolbar-takes-no-room-before-tap', before.height === 0, before);
await phoneReply.locator('.message-body').tap();
const tapped = await toolbar(phone, phoneReply);
check('phone-toolbar-below-bubble-after-tap', tapped.opacity === '1' && tapped.belowBubble, tapped);
await shot(phone, 'tap-phone');
await phoneReply.getByRole('button', { name: '表情回应' }).tap();
await phone.waitForTimeout(250);
await shot(phone, 'reaction-menu-phone');
await phoneReply.getByRole('menuitemradio', { name: '❤️' }).tap();
await phone.waitForSelector('.message.assistant .message-reaction:has-text("❤️")');
await phoneReply.locator('.message-body').tap();
await shot(phone, 'reaction-phone');
await phoneReply.getByRole('button', { name: '回复这条消息' }).tap();
await phone.waitForSelector('.composer-quote');
await shot(phone, 'reply-composer-phone');
report.phoneHorizontalScroll = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('phone-no-horizontal-scroll', report.phoneHorizontalScroll === 0);
await phone.context().close();

// Last, since it changes the chat: recalling takes the message, and the 更多 that opened the dialog, off the page;
// focus lands in the composer below it, not in the rail.
const last = await open({ width: 1280, height: 720 });
const recalled = last.locator('.message.user').last();
await recalled.locator('.message-body').hover();
await recalled.getByRole('button', { name: '更多操作' }).click();
await recalled.getByRole('menuitem', { name: '撤回这条消息' }).click();
await last.getByRole('alertdialog').getByRole('button', { name: '撤回' }).click();
await last.getByRole('alertdialog').waitFor({ state: 'detached' });
await last.waitForTimeout(500);
const afterRecall = await last.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
check('recall-focus-composer', afterRecall === 'chat-composer', afterRecall);
await last.context().close();
// On a touch screen the same recall lands on the conversation, not the composer, so no keyboard pops up.
const touch = await open({ width: 375, height: 812 }, { hasTouch: true, isMobile: true });
const touchRecalled = touch.locator('.message.user').last();
await touchRecalled.locator('.message-body').tap();
await touchRecalled.getByRole('button', { name: '更多操作' }).tap();
await touchRecalled.getByRole('menuitem', { name: '撤回这条消息' }).tap();
await touch.getByRole('alertdialog').getByRole('button', { name: '撤回' }).tap();
await touch.getByRole('alertdialog').waitFor({ state: 'detached' });
await touch.waitForTimeout(500);
const touchFocus = await touch.evaluate(() => ({
  coarse: matchMedia('(pointer: coarse)').matches,
  target: document.activeElement?.id || document.activeElement?.className,
}));
check('touch-recall-focus-not-editable', touchFocus.coarse && touchFocus.target === 'conversation', touchFocus);
await touch.context().close();

await browser.close();
const failures = report.checks.filter(c => !c.ok);
writeFileSync(join(outDir, `message-actions-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(failures.length ? failures : { ok: true, checks: report.checks.length }, null, 2));
process.exit(failures.length ? 1 : 0);
