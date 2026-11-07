import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
// A visual sweep of the real app on a seeded isolated host (seed.mts): every main surface at desktop and phone width,
// with the checks a unit test cannot make. Unit tests missed an unstyled native file input after a chunk split.
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const viewports = {
  desktop: { width:1280, height:900 },
  wide: { width:1920, height:1080 },
  phone: { width:375, height:900 },
};
const MIN_FONT_PX = 11;

async function inspect(p) {
  return p.evaluate((minFont) => {
    const visible = (e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
    };
    const small = [...document.querySelectorAll('body *')]
      .filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && visible(e))
      .filter((e) => parseFloat(getComputedStyle(e).fontSize) < minFont)
      .map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}`);
    return {
      horizontalScroll: document.documentElement.scrollWidth > window.innerWidth,
      smallText: [...new Set(small)],
      visibleFileInputs: [...document.querySelectorAll('input[type=file]')].filter(visible).length,
    };
  }, MIN_FONT_PX);
}

// Group chat (direction A): the seed has no group, so one is made from the first two specialists over the host's API.
const specialists = (await (await fetch(`${base}/api/bots`)).json()).bots.filter(bot => !bot.isMain && bot.status === 'active');
if (!(await (await fetch(`${base}/api/groups`)).json()).groups.length) {
  await fetch(`${base}/api/groups`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: 'e2e-sweep-group', name: '发布准备群', memberBotIds: specialists.slice(0, 2).map(bot => bot.botId) }),
  });
}

/**
 * 建群 → @ 两位 → 停止一位 → 群详情 (design §10). The @ goes through the list with the keyboard; the first member is
 * stopped while it types (the slow host streams replies slowly), the second still replies.
 */
async function groupFlow(p, name, shot, press) {
  await press('.group-item');
  await p.waitForSelector('.group-heading');
  await shot('group-chat');
  const input = p.locator('#chat-composer');
  const listed = await (await fetch(`${base}/api/groups`)).json();
  const [first, second] = listed.groups[0].members;
  await input.click();
  await input.type(`请 @${first.name.slice(0, 1)}`);
  await p.waitForSelector('.mention-picker [role="option"]');
  await shot('group-mention');
  await p.keyboard.press('Enter');
  await input.type(`整理今天的纪要，@${second.name.slice(0, 1)}`);
  await p.keyboard.press('Enter');
  await input.type(`再核对风险（${name}）`);
  await p.keyboard.press('Enter');
  const typing = p.locator('.group-working', { hasText: '正在输入' }).first();
  await typing.waitFor({ timeout: 60000 });
  await shot('group-typing');
  await p.locator(`[aria-label="停止 ${first.name}"]`).click();
  await p.waitForSelector('.group-busy', { state: 'detached', timeout: 120000 });
  await shot('group-done');
  const flow = await p.evaluate(() => ({
    stopped: [...document.querySelectorAll('.group-working')].map(el => el.textContent.trim()),
    speakers: [...document.querySelectorAll('.group-message .group-who strong')].map(el => el.textContent.trim()),
  }));
  await p.click('.group-heading');
  await p.waitForSelector('.side-panel .panel-profile');
  await shot('group-details');
  await p.click('.side-panel [aria-label="关闭面板"]');
  await press('.rail-new');
  await shot('new-menu');
  await p.click('.rail-new-menu [role="menuitem"]:has-text("新建群聊")');
  await p.waitForSelector('[role=dialog]');
  await shot('new-group-dialog');
  return flow;
}

const results = {};
for (const [name, viewport] of Object.entries(viewports)) {
  // DAILYBOT_E2E_COLOR_SCHEME=dark repeats the sweep in dark mode; the gate itself runs light.
  const colorScheme = process.env.DAILYBOT_E2E_COLOR_SCHEME === 'dark' ? 'dark' : 'light';
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme });
  const p = await ctx.newPage();
  const errors = [];
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await p.goto(base);
  await p.waitForSelector('.bot-item', { state: 'attached' });
  await p.waitForTimeout(500);
  const shot = async (state) => {
    await p.waitForTimeout(400);
    await p.screenshot({ path: `${out}/sweep-${state}-${name}.png` });
    results[`${state}-${name}`] = await inspect(p);
  };
  await shot('chat');
  async function press(selector) {
    const railEntry = selector.startsWith('.rail') || selector === '.group-item';
    if (name === 'phone' && railEntry && !await p.locator('.sidebar.open').count()) {
      await p.click('.mobile-menu');
    }
    await p.click(selector);
  }
  // The approved narrow layout uses a drawer, leaving the whole width for the conversation.
  const entries = [['详情', ['.bot-heading']], ['成果', ['.rail-results']]];
  for (const [entry, opens] of entries) {
    for (const selector of opens) await press(selector);
    await shot(`entry-${entry}`);
    await p.goto(base);
    await p.waitForSelector('.bot-item', { state: 'attached' });
  }
  for (const section of ['general', 'notifications', 'models', 'connections', 'channels', 'appshots', 'computer',
    'search', 'memory', 'skills', 'permissions', 'usage', 'updates']) {
    await p.goto(`${base}/#settings/${section}`);
    await p.waitForSelector('[role=dialog]');
    await shot(`settings-${section}`);
  }
  await p.goto(base);
  await p.waitForSelector('.bot-item', { state: 'attached' });
  if (name !== 'phone') {
    await p.click('.sidebar [aria-label*="展开"]').catch(() => {});
    await shot('rail');
  } else {
    await p.click('.mobile-menu');
    await shot('menu');
    await p.locator('.nav-scrim').click({ position: { x: viewport.width - 8, y: 40 } });
  }
  await p.goto(base);
  await p.waitForSelector('.bot-item', { state: 'attached' });
  results[`group-flow-${name}`] = await groupFlow(p, name, shot, press);
  results[`errors-${name}`] = errors;
  await ctx.close();
}
writeFileSync(`${out}/sweep-20261021.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
const failedLayouts = Object.entries(results).filter(([, state]) =>
  state && !Array.isArray(state) && (state.horizontalScroll || state.visibleFileInputs || state.smallText?.length));
assert.deepEqual(failedLayouts, [], 'No overflowing pages, exposed file controls or undersized text');
