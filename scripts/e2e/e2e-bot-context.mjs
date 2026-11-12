import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base), 'Use an isolated loopback host');
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const DEADLINE_MS = 15000;
const POLL_MS = 50;
const report = { synthetic: true, cases: [], failures: [], errors: [] };
async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise(resolveWait => setTimeout(resolveWait, POLL_MS));
  }
  throw new Error(`Timed out: ${label}`);
}
async function captured(promise) {
  let timer;
  try {
    await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Context read was not captured')), DEADLINE_MS);
    })]);
  } finally { clearTimeout(timer); }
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
assert.equal((await api('/api/status')).mode, 'simulation');
const main = (await api('/api/bots')).bots.find(bot => bot.isMain);
const createBot = async name => (await api('/api/bots', { name, purpose: '合成资料核对', requestId: randomUUID() })).bot;
const complete = taskId => until(async () => {
  const task = await api(`/api/tasks/${taskId}`);
  return ['queued', 'running'].includes(task.status) ? undefined : task;
}, taskId);
const note = (bot, title) => api(`/api/bots/${bot.botId}/library`, { title, content: '仅用于合成验收', requestId: randomUUID() });
const attach = (bot, title) => api(`/api/bots/${bot.botId}/attachments`, {
  fileName: title, content: '仅用于本次任务的合成附件', requestId: randomUUID(),
});
const browser = await chromium.launch();
async function fresh(bot, width = 1280) {
  const context = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : width === 1920 ? 1080 : 800 }, reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', id);
  }, bot.botId);
  await page.goto(base);
  await page.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.library-context-line')?.textContent?.includes('正在读取'));
  return page;
}
async function choose(page, bot) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator(`.bot-item[data-bot-id="${bot.botId}"]`).click();
  await page.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
}
async function rendered(page) {
  await page.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
}
async function hold(page, pattern, fail = false) {
  let ready;
  let release;
  let finish;
  let request;
  let used = false;
  const pending = new Promise(resolveReady => { ready = resolveReady; });
  const allowed = new Promise(resolveAllowed => { release = resolveAllowed; });
  const done = new Promise(resolveDone => { finish = resolveDone; });
  await page.route(pattern, async route => {
    if (used) return route.fallback();
    used = true;
    request = route.request();
    const response = await route.fetch();
    ready();
    await allowed;
    if (fail) await route.fulfill({ status: 503, json: { error: '合成旧资料读取失败' } });
    else await route.fulfill({ response });
    finish();
  });
  return {
    captured: () => captured(pending),
    async release() {
      const arrived = page.waitForResponse(response => response.request() === request);
      release();
      await Promise.all([done, arrived]);
      await (await arrived).finished();
      await rendered(page);
    },
  };
}
async function send(page, bot, content) {
  await page.locator('#chat-composer').fill(content);
  const received = page.waitForResponse(response => response.url().endsWith(`/api/bots/${bot.botId}/messages`)
    && response.request().method() === 'POST');
  await page.locator('#chat-composer').press('Enter');
  const response = await received;
  return { status: response.status(), body: await response.json(), request: response.request().postDataJSON() };
}
try {
  for (const width of [1280, 1920, 375]) {
    const bot = await createBot(`资料切换-${width}`);
    const file = await attach(bot, `本次附件-${width}.txt`);
    const page = await fresh(bot, width);
    try {
      await page.locator('.attachment-chips').filter({ hasText: file.title }).waitFor();
      const old = await hold(page, new RegExp(`/api/bots/${bot.botId}/attachments$`));
      await note(bot, '较早资料');
      await old.captured();
      await choose(page, main);
      await choose(page, bot);
      await page.locator('.attachment-chips').filter({ hasText: file.title }).waitFor();
      const first = await send(page, bot, '处理本次附件中的待核事项');
      assert.equal(first.status, 202);
      assert.equal((await complete(first.body.taskId)).status, 'succeeded');
      await note(bot, '较新资料');
      await page.locator('.library-context-line').filter({ hasText: '较新资料' }).waitFor();
      await page.locator('.attachment-chips').waitFor({ state: 'detached' });
      await old.release();
      const visibleFiles = await page.locator('.attachment-chips li').count();
      const line = await page.locator('.library-context-line').innerText();
      const next = await send(page, bot, '继续处理下一项新任务');
      if (next.status === 202) {
        await complete(next.body.taskId);
        await page.locator(`#task-message-${next.body.taskId}-assistant .message-body`).waitFor();
      }
      const result = { name: 'visit-ABA', width, visibleFiles, line, nextStatus: next.status,
        persistedFiles: (await api(`/api/bots/${bot.botId}/attachments`)).attachments.length,
        firstFrozen: first.request.attachmentIds, nextAttachments: next.request.attachmentIds ?? [] };
      report.cases.push(result);
      if (visibleFiles || !line.includes('较新资料') || next.status !== 202 || result.persistedFiles
        || result.firstFrozen?.[0] !== file.id || result.nextAttachments.length) report.failures.push(`ABA:${width}`);
      await page.screenshot({ path: join(out, `bot-context-ABA-${width}.png`) });
    } finally { await page.context().close(); }
  }
  for (const back of [false, true]) {
    const bot = await createBot(`旧资料错误-${back ? 'ABA' : 'AB'}`);
    await note(bot, '首篇资料');
    const page = await fresh(bot);
    try {
      await page.locator('.library-context-line').filter({ hasText: '首篇资料' }).waitFor();
      const old = await hold(page, new RegExp(`/api/bots/${bot.botId}/details$`), true);
      await note(bot, '触发旧读取');
      await old.captured();
      await choose(page, main);
      if (back) {
        await choose(page, bot);
        await page.locator('.library-context-line').filter({ hasText: '触发旧读取' }).waitFor();
      }
      await old.release();
      const alerts = await page.locator('.error-banner').allInnerTexts();
      report.cases.push({ name: `stale-error-${back ? 'ABA' : 'AB'}`, alerts });
      if (alerts.length) report.failures.push(`stale-error:${back}`);
      await page.screenshot({ path: join(out, `bot-context-error-${back ? 'ABA' : 'AB'}.png`) });
    } finally { await page.context().close(); }
  }
  {
    const bot = await createBot('同访问读取排序');
    await note(bot, '原有资料');
    const page = await fresh(bot);
    try {
      const older = await hold(page, new RegExp(`/api/bots/${bot.botId}/details$`));
      await note(bot, '可先展示的资料');
      await older.captured();
      const newer = await hold(page, new RegExp(`/api/bots/${bot.botId}/details$`));
      await note(bot, '后到的新资料');
      await newer.captured();
      await older.release();
      const whilePending = await page.locator('.library-context-line').innerText();
      await newer.release();
      const newest = await page.locator('.library-context-line').innerText();
      const superseded = await hold(page, new RegExp(`/api/bots/${bot.botId}/attachments$`));
      await note(bot, '旧完整快照');
      await superseded.captured();
      const attached = await attach(bot, '最新本次附件.txt');
      await note(bot, '最高已显示资料');
      await page.locator('.library-context-line').filter({ hasText: '最高已显示资料' }).waitFor();
      await page.locator('.attachment-chips').filter({ hasText: attached.title }).waitFor();
      await superseded.release();
      const afterOld = await page.locator('.library-context-line').innerText();
      const files = await page.locator('.attachment-chips li').count();
      report.cases.push({ name: 'same-visit-order', whilePending, newest, afterOld, files });
      if (!whilePending.includes('可先展示的资料') || whilePending.includes('后到的新资料')
        || !newest.includes('后到的新资料') || !afterOld.includes('最高已显示资料') || files !== 1) {
        report.failures.push('same-visit-order');
      }
    } finally { await page.context().close(); }
  }
  for (const lookup of [false, true]) {
    const bot = await createBot(`消费回执-${lookup ? 'lookup' : 'post'}`);
    const file = await attach(bot, '只能消费一次.txt');
    const page = await fresh(bot);
    let releaseNew;
    try {
      let newer = 0;
      const newAllowed = new Promise(resolveAllowed => { releaseNew = resolveAllowed; });
      await page.route(new RegExp(`/api/bots/${bot.botId}/attachments$`), async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        newer++;
        await newAllowed;
        await route.continue();
      });
      const old = await hold(page, new RegExp(`/api/bots/${bot.botId}/attachments$`));
      await note(bot, '触发写前旧快照');
      await old.captured();
      const content = '处理本次只能消费一次的附件';
      let first;
      let uiPosts = 0;
      page.on('request', request => {
        if (request.url().endsWith(`/api/bots/${bot.botId}/messages`) && request.method() === 'POST') uiPosts++;
      });
      if (lookup) {
        const body = { content, attachmentIds: [file.id], requestId: randomUUID() };
        first = await api(`/api/bots/${bot.botId}/messages`, body);
        await page.evaluate(({ botId, body }) => {
          localStorage.setItem(`dailybot.pending.${botId}`, JSON.stringify({
            fingerprint: '合成丢回执的旧指纹', id: body.requestId, body, savedAt: Date.now(),
          }));
        }, { botId: bot.botId, body });
        await page.locator('#chat-composer').fill(content);
        const lookedUp = page.waitForResponse(response => response.url().endsWith(`/messages/requests/${body.requestId}`));
        await page.locator('#chat-composer').press('Enter');
        assert.equal((await lookedUp).status(), 200);
      } else {
        const sent = await send(page, bot, content);
        assert.equal(sent.status, 202);
        first = sent.body;
      }
      await page.locator('.attachment-chips').waitFor({ state: 'detached' });
      await until(() => newer > 0, 'write-after context remains pending');
      await old.release();
      const revived = await page.locator('.attachment-chips li').count();
      const next = await send(page, bot, '处理下一项不带旧附件的任务');
      releaseNew();
      await complete(first.taskId);
      if (next.status === 202) await complete(next.body.taskId);
      const persisted = (await api(`/api/bots/${bot.botId}/attachments`)).attachments.length;
      const nextIds = next.request.attachmentIds ?? [];
      report.cases.push({ name: `consumed-receipt-${lookup ? 'lookup' : 'post'}`, revived, nextStatus: next.status,
        nextIds, uiPosts, persisted });
      if (revived || next.status !== 202 || nextIds.length || persisted || uiPosts !== (lookup ? 1 : 2)) {
        report.failures.push(`consumed-receipt:${lookup}`);
      }
    } finally {
      releaseNew?.();
      await page.context().close();
    }
  }
  for (const back of [false, true]) {
    const bot = await createBot(`消费保留新事实-${back ? 'ABA' : 'same'}`);
    const file = await attach(bot, '本条消费.txt');
    const page = await fresh(bot);
    try {
      const receipt = await hold(page, new RegExp(`/api/bots/${bot.botId}/messages$`));
      const sending = send(page, bot, '只消费发出时选定的附件');
      await receipt.captured();
      if (back) {
        await choose(page, main);
        await choose(page, bot);
      }
      const freshFile = await attach(bot, '发送期间新添.txt');
      await page.locator('.attachment-chips').filter({ hasText: freshFile.title }).waitFor();
      const newRead = await hold(page, new RegExp(`/api/bots/${bot.botId}/details$`));
      await receipt.release();
      assert.equal((await sending).status, 202);
      await newRead.captured();
      const visible = await page.locator('.attachment-chips').allInnerTexts();
      await newRead.release();
      const next = await send(page, bot, '处理发送期间新添的附件');
      if (next.status === 202) await complete(next.body.taskId);
      report.cases.push({ name: `consume-preserves-new-file-${back ? 'ABA' : 'same'}`, visible,
        nextStatus: next.status, nextIds: next.request.attachmentIds ?? [], oldId: file.id, newId: freshFile.id });
      if (!visible.join('').includes(freshFile.title) || next.status !== 202
        || next.request.attachmentIds?.[0] !== freshFile.id || next.request.attachmentIds?.includes(file.id)) {
        report.failures.push(`consume-preserves-new-file:${back}`);
      }
    } finally { await page.context().close(); }
  }
  for (const back of [false, true]) {
    const bot = await createBot(`迟到回执保留持久草稿-${back ? 'ABA' : 'same'}`);
    const page = await fresh(bot);
    try {
      const receipt = await hold(page, new RegExp(`/api/bots/${bot.botId}/messages$`));
      const sending = send(page, bot, '旧访问已发送的合成消息');
      await receipt.captured();
      if (back) {
        await choose(page, main);
        await choose(page, bot);
      }
      const sameTabDisabled = await page.locator('#chat-composer').isDisabled();
      const second = await page.context().newPage();
      await second.goto(base);
      await second.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
      const draft = '新访问另一标签页刚输入的草稿';
      await second.locator('#chat-composer').fill(draft);
      const key = `dailybot.draft.${bot.botId}`;
      const before = await second.evaluate(key => localStorage.getItem(key), key);
      await receipt.release();
      assert.equal((await sending).status, 202);
      await until(async () => !await page.locator('#chat-composer').isDisabled(), 'original send completion');
      const after = await second.evaluate(key => localStorage.getItem(key), key);
      await second.reload();
      await second.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
      const reloaded = await second.locator('#chat-composer').inputValue();
      const name = `old-write-${back ? 'ABA' : 'same'}-preserves-persisted-draft`;
      report.cases.push({ name, sameTabDisabled, before, after, reloaded,
        secondTabRealInput: true });
      if (before !== draft || after !== draft || reloaded !== draft) report.failures.push(name);
    } finally { await page.context().close(); }
  }
  for (const lookup of [false, true]) {
    const bot = await createBot(`迟到回执保留请求身份-${lookup ? 'lookup' : 'post'}`);
    const page = await fresh(bot);
    try {
      let oldReceipt;
      if (lookup) {
        let admitted;
        let oldId;
        const ready = new Promise(resolveReady => { admitted = resolveReady; });
        await page.route(new RegExp(`/api/bots/${bot.botId}/messages$`), async route => {
          oldId = route.request().postDataJSON().requestId;
          assert.equal((await route.fetch()).status(), 202);
          await route.abort('failed');
          admitted();
        });
        await page.locator('#chat-composer').fill('W1已经准入但丢回执');
        await page.locator('#chat-composer').press('Enter');
        await captured(ready);
        await until(async () => !await page.locator('#chat-composer').isDisabled(), 'W1 lost receipt');
        oldReceipt = await hold(page, new RegExp(`/messages/requests/${oldId}$`));
        await page.locator('#chat-composer').fill('核对W1时保留的新草稿');
        await page.locator('#chat-composer').press('Enter');
      } else {
        oldReceipt = await hold(page, new RegExp(`/api/bots/${bot.botId}/messages$`));
        await page.locator('#chat-composer').fill('W1已准入但回执仍在路上');
        await page.locator('#chat-composer').press('Enter');
      }
      await oldReceipt.captured();
      const second = await page.context().newPage();
      await second.goto(base);
      await second.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
      const content = 'W2持久成功但回执丢失的任务';
      await second.locator('#chat-composer').fill(content);
      const checked = second.waitForResponse(response => response.url().includes('/messages/requests/'));
      await second.locator('#chat-composer').press('Enter');
      assert.equal((await checked).status(), 200);
      await until(async () => !await second.locator('#chat-composer').isDisabled(), 'W2 checks previous W1');
      let newerTask;
      let newerBody;
      let ready;
      let used = false;
      const admitted = new Promise(resolveReady => { ready = resolveReady; });
      await second.route(new RegExp(`/api/bots/${bot.botId}/messages$`), async route => {
        if (used) return route.fallback();
        used = true;
        newerBody = route.request().postDataJSON();
        const response = await route.fetch();
        assert.equal(response.status(), 202);
        newerTask = await response.json();
        await route.abort('failed');
        ready();
      });
      await second.locator('#chat-composer').press('Enter');
      await captured(admitted);
      await until(async () => !await second.locator('#chat-composer').isDisabled(), 'W2 lost receipt');
      const key = `dailybot.pending.${bot.botId}`;
      const before = await second.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), key);
      const countBefore = (await api(`/api/bots/${bot.botId}/chat`)).tasks.length;
      await oldReceipt.release();
      await until(async () => !await page.locator('#chat-composer').isDisabled(), 'old W1 receipt completes');
      const after = await second.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), key);
      await second.reload();
      await second.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
      assert.equal(await second.locator('#chat-composer').inputValue(), content);
      const retry = await send(second, bot, content);
      const countAfter = (await api(`/api/bots/${bot.botId}/chat`)).tasks.length;
      const name = `old-${lookup ? 'lookup' : 'post'}-preserves-new-request`;
      report.cases.push({ name, beforeId: before?.id, afterId: after?.id, originalId: newerBody.requestId,
        retryId: retry.request.requestId, originalTask: newerTask.taskId, retryTask: retry.body.taskId, countBefore, countAfter });
      if (before?.id !== newerBody.requestId || after?.id !== newerBody.requestId || retry.status !== 202
        || retry.request.requestId !== newerBody.requestId || retry.body.taskId !== newerTask.taskId
        || countBefore !== 2 || countAfter !== 2) report.failures.push(name);
    } finally { await page.context().close(); }
  }
  for (const back of [false, true]) {
    const bot = await createBot(`迟到写回执-${back ? 'ABA' : 'AB'}`);
    const other = await createBot('接手读取的助手');
    await note(other, '新助手资料');
    const file = await attach(bot, '旧写回执.txt');
    const page = await fresh(bot);
    try {
      const receipt = await hold(page, new RegExp(`/api/bots/${bot.botId}/attachments/${file.id}/keep$`));
      await page.locator('.attachment-chips').getByRole('button', { name: '保存为资料' }).click();
      await receipt.captured();
      if (back) {
        await choose(page, other);
        const changed = await fetch(`${base}/api/bots/${bot.botId}/library/${file.id}`, {
          method: 'PATCH', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expectedRevision: 1, patch: { title: '后来核对的资料', content: '第二版合成事实' } }),
        });
        assert(changed.ok, 'Real persisted revision must succeed');
        await choose(page, bot);
        await page.locator('.library-context-line').filter({ hasText: '后来核对的资料 v2' }).waitFor();
        const freshRead = await hold(page, new RegExp(`/api/bots/${bot.botId}/details$`));
        await receipt.release();
        await freshRead.captured();
        const beforeRefresh = await page.locator('.library-context-line').innerText();
        await freshRead.release();
        const afterRefresh = await page.locator('.library-context-line').innerText();
        report.cases.push({ name: 'old-write-ABA', beforeRefresh, afterRefresh });
        if (!beforeRefresh.includes('后来核对的资料 v2') || !afterRefresh.includes('后来核对的资料 v2')) {
          report.failures.push('old-write-ABA');
        }
      } else {
        const held = [];
        let allow = false;
        await page.route(new RegExp(`/api/bots/${other.botId}/details$`), async route => {
          if (allow) return route.fallback();
          let release;
          let finish;
          const allowed = new Promise(resolveAllowed => { release = resolveAllowed; });
          const done = new Promise(resolveDone => { finish = resolveDone; });
          held.push({ request: route.request(), release, done });
          const response = await route.fetch();
          await allowed;
          await route.fulfill({ response });
          finish();
        });
        await choose(page, other);
        await until(() => held.length, 'new Bot pending context');
        await receipt.release();
        allow = true;
        await Promise.all(held.map(async read => {
          const arrived = page.waitForResponse(response => response.request() === read.request);
          read.release();
          await Promise.all([arrived, read.done]);
        }));
        await rendered(page);
        const line = await page.locator('.library-context-line').innerText();
        const files = await page.locator('.attachment-chips li').count();
        report.cases.push({ name: 'old-write-AB-new-read-completes', line, files });
        if (!line.includes('新助手资料') || files) report.failures.push('old-write-AB-new-read-completes');
      }
    } finally { await page.context().close(); }
  }
  for (const action of ['upload', 'keep', 'discard']) {
    const bot = await createBot(`写回执-${action}`);
    const file = action === 'upload' ? undefined : await attach(bot, `${action}.txt`);
    const page = await fresh(bot);
    try {
      if (file) await page.locator('.attachment-chips').filter({ hasText: file.title }).waitFor();
      let block = false;
      let released = false;
      let ready;
      let unblock;
      let posts = 0;
      const reading = new Promise(resolveReady => { ready = resolveReady; });
      const allowed = new Promise(resolveAllowed => { unblock = resolveAllowed; });
      await page.route(new RegExp(`/api/bots/${bot.botId}/details$`), async route => {
        if (!block) return route.fallback();
        ready();
        await allowed;
        await route.fulfill({ status: 503, json: { error: '合成写后GET读取失败' } });
      });
      const target = action === 'upload' ? `/api/bots/${bot.botId}/attachments`
        : `/api/bots/${bot.botId}/attachments/${file.id}${action === 'keep' ? '/keep' : ''}`;
      await page.route(new RegExp(`${target}$`), async route => {
        if (route.request().method() === 'GET') return route.fallback();
        posts++;
        block = true;
        const response = await route.fetch();
        await route.fulfill({ response });
      });
      const acknowledged = page.waitForResponse(response => response.url().endsWith(target)
        && response.request().method() !== 'GET');
      if (action === 'upload') {
        await page.locator('.library-file-input').setInputFiles({ name: 'upload.txt', mimeType: 'text/plain',
          buffer: Buffer.from('真实文件输入的合成资料') });
      } else if (action === 'keep') await page.locator('.attachment-chips').getByRole('button', { name: '保存为资料' }).click();
      else await page.locator('.attachment-chips').getByRole('button', { name: `移除 ${file.title}` }).click();
      assert((await acknowledged).ok(), `${action}: product write must actually succeed`);
      await captured(reading);
      await rendered(page);
      const busy = await page.getByText('正在添加资料…', { exact: true }).count();
      const filesBeforeRefresh = await page.locator('.attachment-chips li').count();
      const lineBeforeRefresh = await page.locator('.library-context-line').allInnerTexts();
      released = true;
      unblock();
      await page.locator('.error-banner').waitFor();
      await page.waitForFunction(() => !document.querySelector('.library-context-line')?.textContent?.includes('正在读取'));
      const alerts = await page.locator('.error-banner').allInnerTexts();
      const persisted = await api(`/api/bots/${bot.botId}/details`);
      const persistedFiles = (await api(`/api/bots/${bot.botId}/attachments`)).attachments.length;
      const result = { name: `write-${action}-refresh-failed`, posts, busy, filesBeforeRefresh, lineBeforeRefresh,
        alerts, persistedFiles, libraryCount: persisted.library.length };
      report.cases.push(result);
      const wantedFiles = action === 'upload' ? 1 : 0;
      if (posts !== 1 || busy || filesBeforeRefresh !== wantedFiles || persistedFiles !== wantedFiles
        || !alerts.some(text => text.startsWith('资料刷新失败'))
        || (action === 'keep' && (!result.libraryCount || !lineBeforeRefresh.join('').includes(file.title)))) {
        report.failures.push(result.name);
      }
      await page.screenshot({ path: join(out, `bot-context-write-${action}.png`) });
      block = false;
      await choose(page, main);
      await choose(page, bot);
      await page.waitForFunction(() => !document.querySelector('.library-context-line')?.textContent?.includes('正在读取'));
      assert.equal(posts, 1, 'Re-reading must not repeat the successful write');
      assert(released);
    } finally { await page.context().close(); }
  }
  {
    const bot = await createBot('上传结束态隔离');
    const page = await fresh(bot);
    try {
      let block = false;
      let posts = 0;
      let releaseReads;
      let readyRead;
      let readySecond;
      let releaseSecond;
      const readsAllowed = new Promise(resolveAllowed => { releaseReads = resolveAllowed; });
      const reading = new Promise(resolveReady => { readyRead = resolveReady; });
      const secondReady = new Promise(resolveReady => { readySecond = resolveReady; });
      const secondAllowed = new Promise(resolveAllowed => { releaseSecond = resolveAllowed; });
      await page.route(new RegExp(`/api/bots/${bot.botId}/details$`), async route => {
        if (!block) return route.fallback();
        readyRead();
        await readsAllowed;
        await route.fulfill({ status: 503, json: { error: '合成前次上传的刷新失败' } });
      });
      await page.route(new RegExp(`/api/bots/${bot.botId}/attachments$`), async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        posts++;
        block = true;
        const response = await route.fetch();
        if (posts === 2) {
          readySecond();
          await secondAllowed;
        }
        await route.fulfill({ response });
      });
      await page.locator('.library-file-input').setInputFiles({ name: 'first.txt', mimeType: 'text/plain',
        buffer: Buffer.from('第一次合成附件') });
      await captured(reading);
      await page.getByText('正在添加资料…', { exact: true }).waitFor({ state: 'detached' });
      await page.locator('.library-file-input').setInputFiles({ name: 'second.txt', mimeType: 'text/plain',
        buffer: Buffer.from('第二次合成附件') });
      await captured(secondReady);
      await page.getByText('正在添加资料…', { exact: true }).waitFor();
      releaseReads();
      await page.locator('.error-banner').waitFor();
      const busyDuringSecond = await page.getByText('正在添加资料…', { exact: true }).count();
      releaseSecond();
      await page.getByText('正在添加资料…', { exact: true }).waitFor({ state: 'detached' });
      const files = (await api(`/api/bots/${bot.botId}/attachments`)).attachments.length;
      report.cases.push({ name: 'old-refresh-does-not-end-new-upload', busyDuringSecond, posts, files });
      if (busyDuringSecond !== 1 || posts !== 2 || files !== 2) report.failures.push('old-refresh-does-not-end-new-upload');
    } finally { await page.context().close(); }
  }
} finally {
  await browser.close();
  writeFileSync(join(out, 'bot-context-e2e.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exitCode = report.errors.length || report.failures.length ? 1 : 0;
