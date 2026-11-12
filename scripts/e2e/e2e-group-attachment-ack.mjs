import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base), 'Use an isolated loopback Faux host');
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const DEADLINE_MS = 15000;
const POLL_MS = 25;
const report = { synthetic: true, realProductHttp: true, cases: [], failures: [], errors: [] };
async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    if (await read()) return;
    await new Promise(accept => setTimeout(accept, POLL_MS));
  }
  throw new Error(`Timed out: ${label}`);
}
async function api(path, body, method = 'POST') {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: ${response.status}`);
  return response.json();
}
assert.equal((await api('/api/status')).mode, 'simulation');
const member = (await api('/api/bots', {
  name: '消费回执成员', purpose: '只处理合成资料', requestId: randomUUID(),
})).bot;
async function fixture(name = '附件回执验收') {
  const group = await api('/api/groups', {
    name, memberBotIds: [member.botId], requestId: randomUUID(),
  });
  const file = await attach(group, '本次消费.txt');
  return { group, file };
}
function attach(group, fileName) {
  return api(`/api/groups/${group.groupId}/attachments`, {
    fileName, content: '只用于附件消费回执验收', requestId: randomUUID(),
  });
}
async function update(group) {
  const changed = await api(`/api/groups/${group.groupId}`, {
    expectedRevision: group.revision, name: '附件回执验收',
  }, 'PATCH');
  group.revision = changed.revision;
}
const browser = await chromium.launch();
async function fresh(group, width, withFile = true) {
  const context = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : width === 1920 ? 1080 : 800 }, reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    if (!localStorage.getItem('dailybot.selected')) localStorage.setItem('dailybot.selected', `group:${id}`);
  }, group.groupId);
  await page.goto(base);
  await page.locator('.group-heading').waitFor();
  if (withFile) await page.locator('.attachment-chips li').waitFor();
  return page;
}
async function choose(page, group) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator('.group-item').filter({ hasText: group.name }).click();
  await page.locator('.group-heading').filter({ hasText: group.name }).waitFor();
}
async function rendered(page) {
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
}
async function send(page, group, content) {
  await page.locator('#chat-composer').fill(content);
  const received = page.waitForResponse(response => response.url().endsWith(`/api/groups/${group.groupId}/messages`)
    && response.request().method() === 'POST');
  await page.locator('#chat-composer').press('Enter');
  const response = await received;
  return { status: response.status(), body: await response.json(), request: response.request().postDataJSON() };
}
async function settled(taskId) {
  await until(async () => !['queued', 'running'].includes((await api(`/api/tasks/${taskId}`)).status), taskId);
}
async function holdReads(page, group) {
  const first = new Map();
  const captured = new Set();
  const done = [];
  let releaseOld;
  let releaseNew;
  let newer = 0;
  const oldAllowed = new Promise(accept => { releaseOld = accept; });
  const newAllowed = new Promise(accept => { releaseNew = accept; });
  await page.route(new RegExp(`/api/groups/${group.groupId}/(chat|attachments)$`), async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const kind = new URL(route.request().url()).pathname.split('/').at(-1);
    if (!first.has(kind)) {
      let finished;
      done.push(new Promise(accept => { finished = accept; }));
      first.set(kind, route.request());
      const response = await route.fetch();
      captured.add(kind);
      await oldAllowed;
      await route.fulfill({ response });
      finished();
    } else {
      newer++;
      await newAllowed;
      await route.fulfill({ status: 503, json: { error: '合成写后读取失败' } });
    }
  });
  return {
    captured: () => until(() => captured.size === 2, 'old chat and attachment snapshots'),
    pending: () => until(() => newer >= 2, 'new reads pending'),
    async old() { releaseOld(); await Promise.all(done); await rendered(page); },
    release() { releaseOld(); releaseNew(); },
    fail() { releaseNew(); },
  };
}
function record(result, checks) {
  report.cases.push(result);
  for (const [name, passed] of Object.entries(checks)) if (!passed) report.failures.push(`${result.name}:${name}`);
}
async function holdReceipt(page, group, reconcile) {
  let taskId;
  let ready;
  let release;
  let done;
  const captured = new Promise(accept => { ready = accept; });
  const allowed = new Promise(accept => { release = accept; });
  const finished = new Promise(accept => { done = accept; });
  let posts = 0;
  await page.route(new RegExp(`/api/groups/${group.groupId}/messages$`), async route => {
    posts++;
    if (posts > 1) return route.fallback();
    const response = await route.fetch();
    assert.equal(response.status(), 202);
    taskId = (await response.json()).taskId;
    if (reconcile) return route.abort('failed');
    ready();
    await allowed;
    await route.fulfill({ response });
    done();
  });
  if (reconcile) {
    let lookups = 0;
    await page.route(new RegExp(`/api/groups/${group.groupId}/messages/requests/`), async route => {
      if (++lookups > 1) return route.fallback();
      const response = await route.fetch();
      assert(response.ok());
      ready();
      await allowed;
      await route.fulfill({ response });
      done();
    });
  }
  return {
    task: () => taskId,
    posts: () => posts,
    captured: () => captured,
    release,
    async finish() { release(); await finished; await rendered(page); },
  };
}
async function startHeldSend(page, group, receipt, reconcile) {
  await page.locator('#chat-composer').fill('处理本次附件');
  await page.locator('#chat-composer').press('Enter');
  if (reconcile) {
    await page.locator('.error-banner').waitFor();
    await page.locator('#chat-composer').fill('保留这个新草稿');
    await page.locator('#chat-composer').press('Enter');
  }
  await receipt.captured();
  await settled(receipt.task());
}
try {
  for (const width of [1280, 1920, 375]) for (const reconcile of [false, true]) {
    const { group, file } = await fixture();
    const page = await fresh(group, width);
    let reads;
    try {
      reads = await holdReads(page, group);
      await update(group);
      await reads.captured();
      let posts = 0;
      let firstTask;
      let firstRequest;
      await page.route(new RegExp(`/api/groups/${group.groupId}/messages$`), async route => {
        posts++;
        firstRequest ??= route.request().postDataJSON();
        if (!reconcile || posts !== 1) return route.fallback();
        const response = await route.fetch();
        assert.equal(response.status(), 202);
        firstTask = (await response.json()).taskId;
        await route.abort('failed');
      });
      let lookups = 0;
      page.on('request', request => { if (request.url().includes(`/api/groups/${group.groupId}/messages/requests/`)) lookups++; });
      if (reconcile) {
        await page.locator('#chat-composer').fill('处理本次附件');
        await page.locator('#chat-composer').press('Enter');
        await page.locator('.error-banner').waitFor();
        await page.locator('.composer-bottom > button').waitFor({ state: 'visible' });
        await until(() => firstTask !== undefined, 'persisted first task');
        await settled(firstTask);
        await page.locator('#chat-composer').fill('处理下一项新任务');
        const lookup = page.waitForResponse(response => response.url().includes(`/api/groups/${group.groupId}/messages/requests/`));
        await page.locator('#chat-composer').press('Enter');
        assert((await lookup).ok());
      } else {
        const first = await send(page, group, '处理本次附件');
        assert.equal(first.status, 202);
        firstTask = first.body.taskId;
      }
      await reads.pending();
      await rendered(page);
      const chipsWhilePending = await page.locator('.attachment-chips li').count();
      await reads.old();
      const chipsAfterOld = await page.locator('.attachment-chips li').count();
      reads.fail();
      await page.locator('.error-banner').waitFor();
      await page.locator('#chat-composer').fill('处理下一项新任务');
      await until(async () => !await page.locator('.composer-bottom > button').isDisabled(), 'send busy ends');
      await settled(firstTask);
      const next = await send(page, group, '处理下一项新任务');
      if (next.status === 202) await settled(next.body.taskId);
      const files = (await api(`/api/groups/${group.groupId}/attachments`)).attachments;
      const runs = (await api(`/api/groups/${group.groupId}/runs`)).runs;
      const frozen = (await api(`/api/tasks/${firstTask}`)).libraryContext.filter(note => note.attachment).map(note => note.id);
      const result = { name: `${reconcile ? 'read-confirmed' : 'post-confirmed'}-${width}`, width,
        chipsWhilePending, chipsAfterOld, nextStatus: next.status, nextAttachments: next.request.attachmentIds ?? [],
        frozen, posts, lookups, runs: runs.length, persistedFiles: files.length, requestId: firstRequest.requestId };
      record(result, { immediate: chipsWhilePending === 0, stale: chipsAfterOld === 0, next: next.status === 202,
        noConsumedIds: !result.nextAttachments.length, frozen: frozen.length === 1 && frozen[0] === file.id,
        once: posts === 2 && lookups === Number(reconcile) && runs.length === 2, consumed: files.length === 0 });
      await page.screenshot({ path: join(out, `group-attachment-ack-${reconcile ? 'lookup' : 'post'}-${width}.png`) });
    } finally {
      reads?.release();
      await page.context().close();
    }
  }
  for (const reconcile of [false, true]) {
    const { group, file } = await fixture();
    const page = await fresh(group, 1280);
    let receipt;
    let writer;
    try {
      receipt = await holdReceipt(page, group, reconcile);
      await startHeldSend(page, group, receipt, reconcile);
      // A second real client adds a new file after admission; that file was never part of the held request.
      writer = await fresh(group, 1280, false);
      await writer.locator('input[aria-label="选择要附带的文件"]').setInputFiles({
        name: '后来新添.txt', mimeType: 'text/plain', buffer: Buffer.from('下一次消息的新合成文件'),
      });
      await writer.locator('.attachment-chips').filter({ hasText: '后来新添.txt' }).waitFor();
      const nextFile = (await api(`/api/groups/${group.groupId}/attachments`)).attachments[0];
      await update(group);
      await page.locator('.attachment-chips').filter({ hasText: nextFile.title }).waitFor();
      await receipt.finish();
      await page.locator('#chat-composer').fill('使用后来新添的文件');
      await until(async () => !await page.locator('.composer-bottom > button').isDisabled(), 'receipt busy ends');
      const kept = await page.locator('.attachment-chips strong').allInnerTexts();
      const next = await send(page, group, '使用后来新添的文件');
      if (next.status === 202) await settled(next.body.taskId);
      const first = await api(`/api/tasks/${receipt.task()}`);
      const result = { name: `preserve-unconsumed-${reconcile ? 'lookup' : 'post'}`, kept, nextStatus: next.status,
        nextAttachments: next.request.attachmentIds ?? [], posts: receipt.posts(),
        firstAttachments: first.libraryContext.filter(note => note.attachment).map(note => note.id) };
      record(result, { kept: kept.length === 1 && kept[0] === nextFile.title, next: next.status === 202,
        exactFile: result.nextAttachments.length === 1 && result.nextAttachments[0] === nextFile.id,
        frozen: result.firstAttachments.length === 1 && result.firstAttachments[0] === file.id,
        once: result.posts === 2 });
    } finally {
      receipt?.release();
      if (writer) await writer.context().close();
      await page.context().close();
    }
  }
  for (const reconcile of [false, true]) for (const back of [false, true]) {
    const suffix = randomUUID().slice(0, 6);
    const { group } = await fixture(`原访问群-${suffix}`);
    const { group: other, file: otherFile } = await fixture(`接手群-${suffix}`);
    const page = await fresh(group, 1280);
    let receipt;
    try {
      receipt = await holdReceipt(page, group, reconcile);
      await startHeldSend(page, group, receipt, reconcile);
      await choose(page, other);
      let expected = otherFile;
      if (back) {
        expected = await attach(group, '新访问的文件.txt');
        await choose(page, group);
      }
      await page.locator('.attachment-chips').filter({ hasText: expected.title }).waitFor();
      await page.locator('#chat-composer').fill('新访问的草稿');
      await receipt.finish();
      const files = await page.locator('.attachment-chips strong').allInnerTexts();
      const draft = await page.locator('#chat-composer').inputValue();
      const alerts = await page.locator('.error-banner').allInnerTexts();
      await page.reload();
      await page.locator('.group-heading').waitFor();
      const afterReload = await page.locator('#chat-composer').inputValue();
      const result = { name: `old-receipt-${reconcile ? 'lookup' : 'post'}-${back ? 'ABA' : 'AB'}`, files, draft, alerts,
        afterReload,
        persistedIds: (await api(`/api/groups/${back ? group.groupId : other.groupId}/attachments`)).attachments.map(file => file.id) };
      record(result, { kept: files.length === 1 && files[0] === expected.title, draft: draft === '新访问的草稿',
        persistentDraft: afterReload === '新访问的草稿',
        noOldError: alerts.length === 0, persisted: result.persistedIds.length === 1 && result.persistedIds[0] === expected.id });
    } finally {
      receipt?.release();
      await page.context().close();
    }
  }
  for (const reconcile of [false, true]) {
    const suffix = randomUUID().slice(0, 6);
    const { group } = await fixture(`请求归属原群-${suffix}`);
    const { group: other } = await fixture(`请求归属接手-${suffix}`);
    const page = await fresh(group, 1280);
    let receipt;
    try {
      receipt = await holdReceipt(page, group, reconcile);
      await startHeldSend(page, group, receipt, reconcile);
      await choose(page, other);
      await choose(page, group);
      await page.locator('.attachment-chips').waitFor({ state: 'detached' });
      await page.locator('#chat-composer').fill('第二个请求的草稿');
      const lookup = page.waitForResponse(response => response.url().includes(`/api/groups/${group.groupId}/messages/requests/`));
      await page.locator('#chat-composer').press('Enter');
      assert((await lookup).ok());
      const pendingKey = `dailybot.pending.group:${group.groupId}`;
      await until(async () => await page.evaluate(key => localStorage.getItem(key) === null, pendingKey), 'new visit settles W1');
      let secondTask;
      let secondRequest;
      let aborted = false;
      await page.route(new RegExp(`/api/groups/${group.groupId}/messages$`), async route => {
        if (aborted) return route.fallback();
        aborted = true;
        secondRequest = route.request().postDataJSON();
        const response = await route.fetch();
        assert.equal(response.status(), 202);
        secondTask = (await response.json()).taskId;
        await route.abort('failed');
      });
      await until(async () => !await page.locator('.composer-bottom > button').isDisabled(), 'new draft can send');
      await page.locator('#chat-composer').press('Enter');
      await until(() => secondTask !== undefined, 'W2 really admitted');
      await settled(secondTask);
      const before = await page.evaluate(key => localStorage.getItem(key), pendingKey);
      await receipt.finish();
      const after = await page.evaluate(key => localStorage.getItem(key), pendingKey);
      await until(async () => !await page.locator('.composer-bottom > button').isDisabled(), 'explicit retry can send');
      const retry = await send(page, group, '第二个请求的草稿');
      if (retry.status === 202) await settled(retry.body.taskId);
      const runs = (await api(`/api/groups/${group.groupId}/runs`)).runs;
      const result = { name: `new-pending-owner-${reconcile ? 'lookup' : 'post'}`, before, after,
        secondRequestId: secondRequest.requestId, retryRequestId: retry.request.requestId,
        secondTask, retryTask: retry.body.taskId, retryStatus: retry.status, tasks: runs.length };
      record(result, { owned: before !== null && before === after, sameId: retry.request.requestId === secondRequest.requestId,
        sameTask: retry.status === 202 && retry.body.taskId === secondTask, noDuplicate: runs.length === 2 });
    } finally {
      receipt?.release();
      await page.context().close();
    }
  }
  {
    const { group } = await fixture();
    const page = await fresh(group, 1280);
    let receipt;
    try {
      receipt = await holdReceipt(page, group, false);
      await startHeldSend(page, group, receipt, false);
      const second = await page.context().newPage();
      await second.goto(base);
      await second.locator('.group-heading').waitFor();
      await second.locator('#chat-composer').fill('另一个标签页的新草稿');
      await page.bringToFront();
      await receipt.finish();
      await second.bringToFront();
      await second.reload();
      await second.locator('.group-heading').waitFor();
      const afterReload = await second.locator('#chat-composer').inputValue();
      record({ name: 'same-visit-other-tab-draft', afterReload }, { persistent: afterReload === '另一个标签页的新草稿' });
    } finally {
      receipt?.release();
      await page.context().close();
    }
  }
  {
    const suffix = randomUUID().slice(0, 6);
    const { group } = await fixture(`未准入核对-${suffix}`);
    const { group: other } = await fixture(`未准入接手-${suffix}`);
    const page = await fresh(group, 1280);
    let release;
    const allowed = new Promise(accept => { release = accept; });
    let ready;
    const captured = new Promise(accept => { ready = accept; });
    let finished;
    const done = new Promise(accept => { finished = accept; });
    try {
      let posts = 0;
      let secondTask;
      let secondRequest;
      await page.route(new RegExp(`/api/groups/${group.groupId}/messages$`), async route => {
        posts++;
        if (posts === 1) return route.abort('failed');
        if (posts > 2) return route.fallback();
        secondRequest = route.request().postDataJSON();
        const response = await route.fetch();
        assert.equal(response.status(), 202);
        secondTask = (await response.json()).taskId;
        await route.abort('failed');
      });
      let lookups = 0;
      await page.route(new RegExp(`/api/groups/${group.groupId}/messages/requests/`), async route => {
        if (++lookups > 1) return route.fallback();
        const response = await route.fetch();
        assert.equal(response.status(), 404);
        ready();
        await allowed;
        await route.fulfill({ response });
        finished();
      });
      await page.locator('#chat-composer').fill('未到达宿主的原请求');
      await page.locator('#chat-composer').press('Enter');
      await page.locator('.error-banner').waitFor();
      await page.locator('#chat-composer').fill('旧访问等待核对的草稿');
      await page.locator('#chat-composer').press('Enter');
      await captured;
      await choose(page, other);
      await choose(page, group);
      await page.locator('.attachment-chips').getByRole('button', { name: /^移除 / }).click();
      await page.locator('.attachment-chips').waitFor({ state: 'detached' });
      await page.locator('#chat-composer').fill('新访问真正提交的请求');
      await page.locator('#chat-composer').press('Enter');
      await until(() => secondTask !== undefined, 'new visit admits W2 after its own real 404');
      await settled(secondTask);
      const pendingKey = `dailybot.pending.group:${group.groupId}`;
      const before = await page.evaluate(key => localStorage.getItem(key), pendingKey);
      release();
      await done;
      await rendered(page);
      const after = await page.evaluate(key => localStorage.getItem(key), pendingKey);
      const postsAfterOld = posts;
      await until(async () => !await page.locator('.composer-bottom > button').isDisabled(), 'new request retry');
      const retry = await send(page, group, '新访问真正提交的请求');
      if (retry.status === 202) await settled(retry.body.taskId);
      const runs = (await api(`/api/groups/${group.groupId}/runs`)).runs;
      const result = { name: 'old-404-cannot-send-or-replace-new-pending', before, after, postsAfterOld,
        secondRequestId: secondRequest.requestId, retryRequestId: retry.request.requestId,
        secondTask, retryTask: retry.body.taskId, tasks: runs.length };
      record(result, { owned: before !== null && before === after, noOldPost: postsAfterOld === 2,
        sameTask: retry.status === 202 && retry.body.taskId === secondTask,
        sameId: retry.request.requestId === secondRequest.requestId, noDuplicate: runs.length === 1 });
    } finally {
      release();
      await page.context().close();
    }
  }
} catch (error) {
  report.errors.push(error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
  writeFileSync(join(out, 'group-attachment-ack-e2e.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
