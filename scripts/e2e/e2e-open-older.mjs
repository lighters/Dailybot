import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// 2026-10-27: opening a card from 待处理 whose reply is older than the chat's first page loads more of the chat and
// focuses it, instead of doing nothing. Seed: seed.mts, then seed-older-card.mts <dir>, whose JSON is the first argument.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
for (const [name, width, height] of [['1280', 1280, 720], ['1920', 1920, 1080], ['375', 375, 812]]) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.waitForSelector('#chat-composer');
  if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
  await page.locator('.rail-pending').click();
  await page.locator('.pending-panel .result-open', { hasText: '周会改到周二' }).click();
  await page.waitForTimeout(2000);
  const focused = await page.evaluate(() => document.activeElement?.id ?? '');
  const notice = await page.locator('.history-notice').allInnerTexts();
  const alert = await page.locator('[role=alert]').allInnerTexts();
  await page.screenshot({ path: `${out}/open-older-${name}.png` });
  results[name] = { focused, notice, alert, errors };
  if (focused !== `task-message-${seed.taskId}-assistant` || errors.length) failures.push(name);
  await page.context().close();
}
// 显示更早的消息 at the top of the chat loads the earlier page and keeps the reader where they were.
{
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.waitForSelector('.history-more');
  results.noticeBefore = await page.locator('.history-notice').innerText();
  await page.evaluate(() => document.querySelector('.messages').scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(300);
  const firstShown = await page.locator('.messages .message').first().innerText();
  await page.locator('.history-more').click();
  await page.waitForSelector('.history-notice', { state: 'detached' });
  await page.waitForTimeout(300);
  results.oldestLoaded = await page.locator('.messages').innerText().then(text => text.includes('较早的一条'));
  // The message that was at the top is still in view: earlier ones were added above it.
  results.keptPlace = await page.evaluate(text => [...document.querySelectorAll('.messages .message')].some(node => {
    const top = node.getBoundingClientRect().top;
    return node.innerText === text && top >= 0 && top < innerHeight;
  }), firstShown);
  await page.screenshot({ path: `${out}/show-earlier-1280.png` });
  if (!results.noticeBefore.includes('已显示最近 200 条') || !results.oldestLoaded || !results.keptPlace) failures.push('show-earlier');
  // Back at the latest messages, the chat asks for its first page again instead of all it had widened to.
  const chatAsks = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/chat')) chatAsks.push(request.url());
  });
  await page.evaluate(() => {
    const box = document.querySelector('.messages');
    box.scrollTo({ top: box.scrollHeight, behavior: 'instant' });
  });
  await page.waitForTimeout(300);
  await page.fill('#chat-composer', '回到最新消息后的一条');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.messages')?.innerText.includes('回到最新消息后的一条'));
  await page.waitForTimeout(1500);
  results.chatAsksAfterBottom = chatAsks.map(url => new URL(url).search);
  results.noticeAfterBottom = await page.locator('.history-notice').allInnerTexts();
  if (!chatAsks.length || chatAsks.some(url => url.includes('limit='))) failures.push('back-to-latest');
  // Earlier messages loaded again and read after a visit to the latest stay through the next refresh.
  await page.evaluate(() => document.querySelector('.messages').scrollTo({ top: 0, behavior: 'instant' }));
  await page.locator('.history-more').click();
  await page.waitForFunction(() => document.querySelector('.messages')?.innerText.includes('较早的一条'));
  await page.evaluate(() => {
    const box = document.querySelector('.messages');
    box.scrollTo({ top: box.scrollHeight, behavior: 'instant' });
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => document.querySelector('.messages').scrollTo({ top: 0, behavior: 'instant' }));
  const asked = chatAsks.length;
  // The safety refresh runs every 30 seconds while the event stream is connected.
  for (let waited = 0; chatAsks.length === asked && waited < 40000; waited += 500) await page.waitForTimeout(500);
  await page.waitForTimeout(500);
  results.asksAfterReadingBack = chatAsks.slice(asked).map(url => new URL(url).search);
  results.keptAfterReadingBack = await page.locator('.messages').innerText().then(text => text.includes('较早的一条'));
  if (results.asksAfterReadingBack.length === 0 || !results.keptAfterReadingBack) failures.push('read-back');
  // Another assistant's chat starts from its own first page, not the widened one of the chat just left.
  const beforeSwitch = chatAsks.length;
  // The rail may keep the assistant list folded; what is checked here is the request, not the rail.
  await page.evaluate(() => [...document.querySelectorAll('.bot-item-text')]
    .find(node => node.textContent === '会议助手')?.closest('button')?.click());
  for (let waited = 0; chatAsks.length === beforeSwitch && waited < 5000; waited += 100) await page.waitForTimeout(100);
  results.firstAskAfterSwitch = chatAsks[beforeSwitch] ? new URL(chatAsks[beforeSwitch]).search : 'none';
  if (results.firstAskAfterSwitch !== '') failures.push('switch');
  await page.context().close();
}

// Hold actual HTTP snapshots until the next visit/read has rendered; no elapsed delay decides the arrival order.
const listedResponse = await fetch(`${base}/api/bots`);
if (!listedResponse.ok) throw new Error(`bots: HTTP ${listedResponse.status}`);
const bots = (await listedResponse.json()).bots;
const main = bots.find(bot => bot.isMain);
const meeting = bots.find(bot => bot.name === '会议助手');
const mainChat = new RegExp(`/api/bots/${main.botId}/chat(?:\\?limit=\\d+)?$`);
const mainWidened = new RegExp(`/api/bots/${main.botId}/chat\\?limit=\\d+$`);
async function racePage(width = 1280) {
  const context = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : width === 1920 ? 1080 : 720 }, reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.on('pageerror', error => failures.push(`race-pageerror:${error.message}`));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.locator('.history-more').waitFor();
  return page;
}
async function chooseChat(page, bot) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator(`.bot-item[data-bot-id="${bot.botId}"]`).click();
  await page.waitForFunction(name => document.querySelector('.bot-heading')?.textContent?.includes(name), bot.name);
}
async function rendered(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function holdRead(page, pattern, fail = false) {
  let release;
  let ready;
  let finished;
  let request;
  const released = new Promise(resolve => { release = resolve; });
  const captured = new Promise(resolve => { ready = resolve; });
  const completed = new Promise(resolve => { finished = resolve; });
  // Keep routing active while another held request exists; removing the last handler can release it early.
  let capturedOnce = false;
  const handler = async route => {
    if (capturedOnce) return route.fallback();
    capturedOnce = true;
    request = route.request();
    try {
      const response = await route.fetch();
      ready();
      await released;
      if (fail) {
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"合成旧读取失败"}' });
      } else await route.fulfill({ response });
      finished();
    } catch (error) {
      ready();
      finished(error);
    }
  };
  await page.route(pattern, handler);
  return {
    captured,
    async release() {
      const arrived = page.waitForResponse(response => response.request() === request);
      release();
      const [failure, response] = await Promise.all([completed, arrived]);
      if (failure) throw failure;
      await response.finished();
      await rendered(page);
    },
  };
}
const atLatest = page => page.locator('.messages').evaluate(box => box.scrollHeight - box.scrollTop - box.clientHeight < 80);
for (const width of [1280, 1920, 375]) {
  const page = await racePage(width);
  try {
    const held = await holdRead(page, mainWidened);
    await page.locator('.history-more').click();
    await held.captured;
    await chooseChat(page, meeting);
    await page.locator('.messages .message').first().waitFor();
    await chooseChat(page, main);
    await page.locator('.history-more').waitFor();
    await held.release();
    const result = {
      notice: await page.locator('.history-notice').allInnerTexts(),
      older: (await page.locator('.messages').innerText()).includes('较早的一条'),
      atLatest: await atLatest(page),
    };
    results[`switchEarlier${width}`] = result;
    await page.screenshot({ path: `${out}/switch-earlier-${width}.png` });
    if (result.older || !result.notice.some(text => text.includes('已显示最近 200 条')) || !result.atLatest) {
      failures.push(`switch-earlier:${width}`);
    }
  } finally { await page.context().close(); }
}
// An older reply opened on the first visit must not reopen itself when that assistant is visited again.
{
  const page = await racePage();
  try {
    const oldRead = await holdRead(page, mainWidened);
    await page.locator('.rail-pending').click();
    await page.locator('.pending-panel .result-open').filter({ hasText: '周会改到周二' }).click();
    await oldRead.captured;
    await chooseChat(page, meeting);
    await page.locator('.messages .message').first().waitFor();
    await oldRead.release();
    await chooseChat(page, main);
    await page.locator('.history-more').waitFor();
    await rendered(page);
    const focused = await page.evaluate(() => document.activeElement?.id ?? '');
    const latest = await atLatest(page);
    results.switchOpenOlder = { focused, latest };
    await page.screenshot({ path: `${out}/switch-open-older-1280.png` });
    if (focused === `task-message-${seed.taskId}-assistant` || !latest) failures.push('switch-open-older');
  } finally { await page.context().close(); }
}
// The first failed visit cannot clear the second visit's loading indicator, error state or reading anchor.
{
  const page = await racePage();
  try {
    const oldRead = await holdRead(page, mainWidened, true);
    await page.locator('.history-more').click();
    await oldRead.captured;
    await chooseChat(page, meeting);
    await page.locator('.messages .message').first().waitFor();
    await chooseChat(page, main);
    await page.locator('.history-more').waitFor();
    const nextRead = await holdRead(page, mainWidened);
    await page.locator('.messages').evaluate(box => box.scrollTo({ top: 0, behavior: 'instant' }));
    await rendered(page);
    const firstShown = await page.locator('.messages .message').first().innerText();
    await page.locator('.history-more').click();
    await nextRead.captured;
    await oldRead.release();
    const busy = await page.locator('.messages').getAttribute('aria-busy');
    const errors = await page.locator('.error-banner').allInnerTexts();
    await nextRead.release();
    await page.waitForFunction(() => document.querySelector('.messages')?.textContent.includes('较早的一条'));
    const kept = await page.locator('.messages .message').evaluateAll((messages, text) => messages.some(node => {
      const rect = node.getBoundingClientRect();
      return node.innerText === text && rect.top >= 0 && rect.top < innerHeight;
    }), firstShown);
    results.staleFailure = { busy, errors, kept };
    await page.screenshot({ path: `${out}/stale-failure-1280.png` });
    if (busy !== 'true' || errors.length || !kept) failures.push('stale-failure');
  } finally { await page.context().close(); }
}
// A newer actual chat snapshot remains visible after an older snapshot from the same visit arrives.
{
  const page = await racePage();
  try {
    await chooseChat(page, meeting);
    await page.locator('.messages .message').first().waitFor();
    const oldRead = await holdRead(page, mainChat);
    await chooseChat(page, main);
    await oldRead.captured;
    const sent = '旧快照晚到之后仍保留的新消息（合成验收）';
    await page.locator('#chat-composer').fill(sent);
    await page.locator('#chat-composer').press('Enter');
    await page.waitForFunction(text => document.querySelector('.messages')?.textContent.includes(text), sent);
    await page.evaluate(text => {
      window.chatSnapshotLosses = 0;
      const box = document.querySelector('.messages');
      new MutationObserver(() => {
        if (!box.textContent.includes(text)) window.chatSnapshotLosses++;
      }).observe(box, { childList: true, subtree: true, characterData: true });
    }, sent);
    await oldRead.release();
    const loss = await page.evaluate(() => window.chatSnapshotLosses);
    results.lateSnapshot = { loss, shown: (await page.locator('.messages').innerText()).includes(sent) };
    await page.screenshot({ path: `${out}/late-snapshot-1280.png` });
    if (loss || !results.lateSnapshot.shown) failures.push('late-snapshot');
  } finally { await page.context().close(); }
}

await browser.close();
writeFileSync(`${out}/open-older-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
