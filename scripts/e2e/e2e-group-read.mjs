import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base), 'An isolated loopback host is required');
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const DEADLINE_MS = 15_000;
const POLL_MS = 50;
const report = { synthetic: true, cases: [], errors: [], failures: [] };
async function until(read, description) {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise(resolveWait => setTimeout(resolveWait, POLL_MS));
  }
  throw new Error(`Timed out: ${description}`);
}
async function api(path, body) {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: HTTP ${response.status}`);
  return response.json();
}
await until(async () => {
  try { return (await fetch(base + '/api/status')).ok; } catch { return false; }
}, 'temporary host');
assert.equal((await api('/api/status')).mode, 'simulation', 'Group reads must not call a real model');
const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const member = (await api('/api/bots', { name: '群读取核对', purpose: '仅用于合成验收', requestId: randomUUID() })).bot;
const complete = taskId => until(async () => {
  const task = await api(`/api/tasks/${taskId}`);
  return ['queued', 'running'].includes(task.status) ? undefined : task;
}, taskId);
async function group(name) {
  const value = await api('/api/groups', { name, memberBotIds: [member.botId], requestId: randomUUID() });
  const task = await api(`/api/groups/${value.groupId}/messages`, { content: `首条消息 ${name}`, requestId: randomUUID() });
  assert.equal((await complete(task.taskId)).status, 'succeeded');
  return value;
}
const browser = await chromium.launch();
async function pageFor(value, width) {
  const context = await browser.newContext({
    viewport: { width, height: width === 1920 ? 1080 : width === 375 ? 812 : 800 }, reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', `group:${id}`);
  }, value.groupId);
  await page.goto(base);
  await page.locator('.group-conversation .messages').filter({ hasText: `首条消息 ${value.name}` }).waitFor();
  return page;
}
async function rendered(page) {
  await page.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
}
async function hold(page, pattern, fail = false) {
  let captured;
  let release;
  let finish;
  let request;
  let used = false;
  const ready = new Promise(resolveReady => { captured = resolveReady; });
  const allowed = new Promise(resolveAllowed => { release = resolveAllowed; });
  const done = new Promise(resolveDone => { finish = resolveDone; });
  // Keep handlers registered while reads overlap; disabling interception can release another held request.
  await page.route(pattern, async route => {
    if (used) return route.fallback();
    used = true;
    request = route.request();
    const response = await route.fetch();
    captured();
    await allowed;
    if (fail) await route.fulfill({ status: 503, json: { error: '合成旧群读取失败' } });
    else await route.fulfill({ response });
    finish();
  });
  return {
    async captured() {
      let timer;
      try {
        await Promise.race([ready, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Read not captured: ${pattern}`)), DEADLINE_MS);
        })]);
      } finally { clearTimeout(timer); }
    },
    async release() {
      const arrived = page.waitForResponse(response => response.request() === request);
      release();
      await Promise.all([done, arrived]);
      await (await arrived).finished();
      await rendered(page);
    },
  };
}
async function select(page, value) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.getByRole('button', { name: `打开群聊 ${value.name}，`, exact: false }).click();
  await page.locator('.group-conversation .messages').filter({ hasText: `首条消息 ${value.name}` }).waitFor();
}
async function mainChat(page) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator(`.bot-item[data-bot-id="${main.botId}"]`).click();
  await page.locator('.group-conversation').waitFor({ state: 'detached' });
}
try {
  for (const width of [1280, 1920, 375]) {
    const value = await group(`群读取-${width}`);
    const attachment = await api(`/api/groups/${value.groupId}/attachments`, {
      fileName: `合成附件-${width}.txt`, content: '资料只属于这次发送，已消费后不能复活。', requestId: randomUUID(),
    });
    const page = await pageFor(value, width);
    try {
      const older = await hold(page, new RegExp(`/api/groups/${value.groupId}/chat$`));
      const oldFiles = await hold(page, new RegExp(`/api/groups/${value.groupId}/attachments$`));
      await page.reload();
      await Promise.all([older.captured(), oldFiles.captured()]);
      const marker = `新消息不能被旧群快照抹去 ${width}`;
      const sent = await api(`/api/groups/${value.groupId}/messages`, {
        content: marker, attachmentIds: [attachment.id], requestId: randomUUID(),
      });
      assert.equal((await complete(sent.taskId)).status, 'succeeded');
      await page.locator('.group-conversation .messages').filter({ hasText: marker }).waitFor();
      await page.locator('.attachment-chips').waitFor({ state: 'detached' });
      await page.evaluate(text => {
        window.groupReadLosses = 0;
        const box = document.querySelector('.group-conversation .messages');
        new MutationObserver(() => {
          if (!box.textContent.includes(text)) window.groupReadLosses++;
        }).observe(box, { childList: true, subtree: true, characterData: true });
      }, marker);
      await oldFiles.release();
      await older.release();
      const result = {
        name: 'ordered-chat-and-consumed-attachments', width,
        losses: await page.evaluate(() => window.groupReadLosses),
        shown: (await page.locator('.group-conversation .messages').innerText()).includes(marker),
        files: await page.locator('.attachment-chips li').count(),
        persistedFiles: (await api(`/api/groups/${value.groupId}/attachments`)).attachments.length,
        taskId: sent.taskId,
      };
      report.cases.push(result);
      if (result.losses || !result.shown || result.files || result.persistedFiles) report.failures.push(`ordered:${width}`);
      await page.waitForFunction(() => !document.querySelector('.group-working'));
      await page.screenshot({ path: join(out, `group-read-ordered-${width}.png`) });
      assert(await page.locator('#chat-composer').isEnabled(), 'Read completion must not leave sending locked');
    } finally { await page.context().close(); }
  }
  {
    const value = await group('同群旧错误');
    const page = await pageFor(value, 1280);
    try {
      const older = await hold(page, new RegExp(`/api/groups/${value.groupId}/chat$`), true);
      await page.reload();
      await older.captured();
      const marker = '旧错误不能盖过新的群聊读取';
      const sent = await api(`/api/groups/${value.groupId}/messages`, { content: marker, requestId: randomUUID() });
      assert.equal((await complete(sent.taskId)).status, 'succeeded');
      await page.locator('.group-conversation .messages').filter({ hasText: marker }).waitFor();
      await older.release();
      const alerts = await page.locator('.error-banner').allInnerTexts();
      report.cases.push({ name: 'same-group-stale-error', alerts });
      if (alerts.length) report.failures.push('same-group-stale-error');
      await page.screenshot({ path: join(out, 'group-read-same-group-error.png') });
    } finally { await page.context().close(); }
  }
  for (const returnToGroup of [false, true]) {
    const value = await group(`群访问-${returnToGroup ? 'ABA' : 'AB'}`);
    const page = await pageFor(value, 1280);
    try {
      const older = await hold(page, new RegExp(`/api/groups/${value.groupId}/chat$`), true);
      await page.reload();
      await older.captured();
      await mainChat(page);
      if (returnToGroup) await select(page, value);
      await page.locator('#chat-composer').fill('本次访问的新草稿');
      await older.release();
      const result = {
        name: returnToGroup ? 'visit-ABA' : 'visit-AB', alerts: await page.locator('.error-banner').allInnerTexts(),
        draft: await page.locator('#chat-composer').inputValue(),
      };
      report.cases.push(result);
      if (result.alerts.length || result.draft !== '本次访问的新草稿') report.failures.push(result.name);
      await page.screenshot({ path: join(out, `group-read-${result.name}.png`) });
    } finally { await page.context().close(); }
  }
} finally {
  await browser.close();
  writeFileSync(join(out, 'group-read-e2e.json'), `${JSON.stringify(report, null, 2)}\n`);
}
console.log(JSON.stringify(report));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
