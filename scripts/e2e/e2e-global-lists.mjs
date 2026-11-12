import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base), 'Use a separate temporary loopback host');
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const DEADLINE_MS = 15000;
const POLL_MS = 25;
const report = { synthetic: true, realProductHttp: true, cases: [], failures: [], errors: [] };
async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (!await read()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await new Promise(accept => setTimeout(accept, POLL_MS));
  }
}
async function captured(promise) {
  let timer;
  try {
    await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Request was not captured')), DEADLINE_MS);
    })]);
  } finally { clearTimeout(timer); }
}
async function api(path, body, method = 'POST') {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: HTTP ${response.status}`);
  return response.json();
}
await until(async () => { try { return (await fetch(base + '/api/status')).ok; } catch { return false; } }, 'temporary host');
assert.equal((await api('/api/status')).mode, 'simulation');
const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const browser = await chromium.launch();
async function pageFor(bot, width = 1280) {
  const context = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : width === 1920 ? 1080 : 800 }, reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', id);
  }, bot.botId);
  return page;
}
async function rendered(page) {
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
}
async function rail(page, name) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.getByRole('button', { name, exact: true }).click();
}
async function holdList(page, fail = false) {
  let ready;
  let release;
  let releaseFuture;
  let request;
  let snapshot;
  let used = false;
  let blocked = false;
  const pending = new Promise(accept => { ready = accept; });
  const allowed = new Promise(accept => { release = accept; });
  const future = new Promise(accept => { releaseFuture = accept; });
  await page.route(/\/api\/bots$/u, async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    if (used) {
      if (blocked) await future;
      return route.continue();
    }
    used = true;
    request = route.request();
    const response = await route.fetch();
    snapshot = await response.json();
    ready();
    await allowed;
    if (fail) await route.fulfill({ status: 503, json: { error: '合成旧全局列表读取失败' } });
    else await route.fulfill({ response });
  });
  return {
    captured: () => captured(pending),
    blockFuture: () => { blocked = true; },
    request: () => request,
    snapshot: () => snapshot,
    unblock: () => { release(); releaseFuture(); },
    async release() {
      const arrived = page.waitForResponse(response => response.request() === request);
      release();
      await arrived;
      await (await arrived).finished();
      await rendered(page);
    },
  };
}
async function createInUi(page, name) {
  await rail(page, '新建');
  await page.getByRole('menuitem', { name: /新建助手/u }).click();
  const dialog = page.getByRole('dialog', { name: '认识你的新伙伴' });
  await dialog.getByLabel('名字', { exact: true }).fill(name);
  await dialog.getByLabel('它负责什么', { exact: true }).fill('仅用于全局读取顺序的合成助手');
  const received = page.waitForResponse(response => response.url().endsWith('/api/bots') && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: '创建并开始聊天', exact: true }).click();
  const response = await received;
  assert.equal(response.status(), 201);
  return (await response.json()).bot;
}
async function view(page, bot) {
  return {
    heading: await page.locator('.bot-heading').allInnerTexts(),
    rail: await page.locator(`.bot-item[data-bot-id="${bot.botId}"]`).count(),
    selected: await page.evaluate(() => localStorage.getItem('dailybot.selected')),
    sendDisabled: await page.getByRole('button', { name: '发送消息', exact: true }).isDisabled(),
    alerts: await page.locator('.error-banner').allInnerTexts(),
  };
}
async function creation(kind, width, pendingFresh, fail) {
  const page = await pageFor(main, width);
  let old;
  try {
    if (kind === 'refresh') old = await holdList(page, fail);
    await page.goto(base);
    if (kind === 'activity') {
      await page.locator('.bot-heading').filter({ hasText: main.name }).waitFor();
      old = await holdList(page, fail);
      await rail(page, '目标');
      await page.getByRole('button', { name: '关闭面板', exact: true }).click();
    }
    await old.captured();
    if (pendingFresh) old.blockFuture();
    const name = `列表-${kind}-${width}-${pendingFresh ? 'pending' : fail ? 'error' : 'shown'}`;
    const fresh = pendingFresh ? undefined : page.waitForResponse(async response => {
      if (!response.url().endsWith('/api/bots') || response.request().method() !== 'GET'
        || response.request() === old.request()) return false;
      return (await response.json()).bots.some(bot => bot.name === name);
    });
    const bot = await createInUi(page, name);
    assert(!old.snapshot().bots.some(item => item.botId === bot.botId));
    if (fresh) {
      await fresh;
      await page.locator('.bot-heading').filter({ hasText: name }).waitFor();
    }
    await rendered(page);
    await page.locator('#chat-composer').fill('给新助手的尚未发送草稿');
    const before = await view(page, bot);
    old.blockFuture();
    await old.release();
    const after = await view(page, bot);
    const persisted = (await api('/api/bots')).bots.find(item => item.botId === bot.botId);
    const tasks = (await api(`/api/bots/${bot.botId}/chat`)).tasks.length;
    const label = `${kind}-${width}-${pendingFresh ? 'pending' : fail ? 'error' : 'shown'}`;
    report.cases.push({ name: label, before, after, persisted: persisted?.status, tasks });
    if (!before.heading.join('').includes(name) || before.rail !== 1 || before.sendDisabled
      || !after.heading.join('').includes(name) || after.rail !== 1 || after.selected !== bot.botId
      || after.sendDisabled || after.alerts.length || persisted?.status !== 'active' || tasks) report.failures.push(label);
    await page.screenshot({ path: join(out, `global-list-${label}.png`) });
  } finally {
    old?.unblock();
    await page.context().close();
  }
}
try {
  for (const width of [1280, 1920, 375]) {
    for (const kind of ['activity', 'refresh']) await creation(kind, width, false, false);
  }
  for (const kind of ['activity', 'refresh']) {
    await creation(kind, 1280, true, false);
    await creation(kind, 1280, false, true);
  }
  {
    const bot = (await api('/api/bots', { name: '顺序第一版', purpose: '只用合成资料', requestId: randomUUID() })).bot;
    const page = await pageFor(bot);
    let older;
    let newer;
    try {
      await page.goto(base);
      await page.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
      older = await holdList(page);
      await api(`/api/bots/${bot.botId}`, { expectedProfileVersion: 1, patch: { name: '可先显示的第二版' } }, 'PATCH');
      await older.captured();
      older.blockFuture();
      newer = await holdList(page);
      newer.blockFuture();
      await api(`/api/bots/${bot.botId}`, { expectedProfileVersion: 2, patch: { name: '随后确认的第三版' } }, 'PATCH');
      await rail(page, '目标');
      await page.getByRole('button', { name: '关闭面板', exact: true }).click();
      await newer.captured();
      await older.release();
      const pending = await page.locator('.bot-heading').innerText();
      await newer.release();
      const shown = await page.locator('.bot-heading').innerText();
      report.cases.push({ name: 'eligible-old-success-while-newer-pending', pending, shown });
      if (!pending.includes('可先显示的第二版') || !shown.includes('随后确认的第三版')) {
        report.failures.push('eligible-old-success-while-newer-pending');
      }
    } finally { older?.unblock(); newer?.unblock(); await page.context().close(); }
  }
  {
    const page = await pageFor(main);
    let release;
    let releaseLists;
    try {
      await page.goto(base);
      await page.locator('.bot-heading').filter({ hasText: main.name }).waitFor();
      let ready;
      let created;
      const capturedPost = new Promise(accept => { ready = accept; });
      const allowed = new Promise(accept => { release = accept; });
      const listsAllowed = new Promise(accept => { releaseLists = accept; });
      let blockLists = false;
      await page.route(/\/api\/bots$/u, async route => {
        if (route.request().method() === 'GET') {
          if (blockLists) await listsAllowed;
          return route.continue();
        }
        const response = await route.fetch();
        created = (await response.json()).bot;
        ready();
        await allowed;
        await route.fulfill({ response });
      });
      const creation = createInUi(page, '迟到的第一版创建回执');
      await captured(capturedPost);
      const listed = page.waitForResponse(async response => response.url().endsWith('/api/bots')
        && response.request().method() === 'GET' && (await response.json()).bots.some(bot => bot.botId === created.botId
          && bot.profileVersion === 2));
      await api(`/api/bots/${created.botId}`, { expectedProfileVersion: 1,
        patch: { name: '另一端已确认的新版名字', purpose: '第二版合成职责' } }, 'PATCH');
      await listed;
      await page.locator(`.bot-item[data-bot-id="${created.botId}"]`).filter({ hasText: '另一端已确认的新版名字' }).waitFor();
      blockLists = true;
      release();
      await creation;
      await page.locator('.bot-heading').waitFor();
      await rendered(page);
      const heading = await page.locator('.bot-heading').innerText();
      const persisted = (await api('/api/bots')).bots.find(bot => bot.botId === created.botId);
      report.cases.push({ name: 'create-receipt-preserves-newer-profile', heading, profileVersion: persisted.profileVersion });
      if (!heading.includes('另一端已确认的新版名字') || persisted.profileVersion !== 2) {
        report.failures.push('create-receipt-preserves-newer-profile');
      }
    } finally { release?.(); releaseLists?.(); await page.context().close(); }
  }
  for (const fail of [false, true]) {
    const bot = (await api('/api/bots', { name: `过期global仍读chat-${fail}`, purpose: '只用合成资料', requestId: randomUUID() })).bot;
    const page = await pageFor(bot);
    let old;
    try {
      await page.goto(base);
      await page.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
      old = await holdList(page, fail);
      await page.locator('#chat-composer').fill('第一份真实UI合成任务');
      const posted = page.waitForResponse(response => response.url().endsWith(`/api/bots/${bot.botId}/messages`)
        && response.request().method() === 'POST');
      await page.locator('#chat-composer').press('Enter');
      assert.equal((await posted).status(), 202);
      await old.captured();
      const current = page.waitForResponse(response => response.url().endsWith('/api/bots')
        && response.request().method() === 'GET' && response.request() !== old.request());
      await rail(page, '目标');
      await current;
      await page.getByRole('button', { name: '关闭面板', exact: true }).click();
      await rendered(page);
      old.blockFuture();
      const second = await api(`/api/bots/${bot.botId}/messages`, { content: '新鲜chat必须读到的另一端消息', requestId: randomUUID() });
      await old.release();
      await until(async () => (await page.locator(`#task-message-${second.taskId}-user`).count()) > 0, 'fresh chat after stale global');
      const alerts = await page.locator('.error-banner').allInnerTexts();
      const label = `stale-global-${fail ? 'failure' : 'success'}-still-reads-chat`;
      report.cases.push({ name: label, taskId: second.taskId, visible: true, alerts });
      if (alerts.length) report.failures.push(label);
    } catch (error) {
      const label = `stale-global-${fail ? 'failure' : 'success'}-still-reads-chat`;
      report.cases.push({ name: label, error: error.message });
      report.failures.push(label);
    } finally { old?.unblock(); await page.context().close(); }
  }
} finally {
  await browser.close();
  writeFileSync(join(out, 'global-lists-e2e.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
