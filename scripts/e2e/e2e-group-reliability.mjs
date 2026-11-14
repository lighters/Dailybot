import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Run only against an isolated synthetic host. DAILYBOT_E2E_DATA_DIR supplies read-only call-ledger evidence.
// pw-local --project <repo> node scripts/e2e/e2e-group-reliability.mjs <output directory>
const base = process.env.DAILYBOT_E2E_BASE;
const dataDir = process.env.DAILYBOT_E2E_DATA_DIR;
const outDir = process.argv[2];
assert(base && dataDir && outDir, 'Set DAILYBOT_E2E_BASE, DAILYBOT_E2E_DATA_DIR and an output directory');
assert(/^https?:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base), 'An explicit isolated loopback host is required');
const realTmp = realpathSync(tmpdir());
const realData = realpathSync(dataDir);
assert(realData !== realTmp && realData.startsWith(`${realTmp}${sep}`), 'Only temporary data under OS tmpdir is allowed');
mkdirSync(outDir, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const report = {
  base, dataDir: realData, simulation: true, startedAt: new Date().toISOString(),
  mockedFaults: [
    'G2-unknown-outcome-replay: page.route abort(failed) & 401 before unroute real HTTP retry',
    'G2-offline-admission-rejection: page.route abort(internetdisconnected) before unroute real HTTP 403 & recovery',
  ],
  cases: [], failures: [],
};
let ledger;
let browser;
const tag = `reliability-${randomUUID().slice(0, 8)}`;
const api = async (path, body) => {
  const response = await fetch(`${base}${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
  return response.json();
};
const bot = async (name, purpose) => (await api('/api/bots', { name, purpose, requestId: randomUUID() })).bot;
const group = (name, members) => api('/api/groups', {
  name: `${tag}-${name}`, memberBotIds: members.map(member => member.botId), requestId: randomUUID(),
});
const chat = value => api(`/api/groups/${value.groupId}/chat`);
const waitFor = async (predicate, explanation) => {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  throw new Error(`Timed out: ${explanation}`);
};
const complete = async (value, id) => waitFor(async () => {
  const state = await chat(value);
  const task = state.tasks.find(task => task.taskId === id);
  return task && !['queued', 'running'].includes(task.status) ? { state, task } : undefined;
}, `group task ${id}`);
const callCount = state => {
  const ids = [...state.tasks, ...state.delegatedTasks].map(task => task.taskId);
  if (!ids.length) return 0;
  return Number(ledger.prepare(`SELECT count(*) AS n FROM calls WHERE run_id IN (${ids.map(() => '?').join(',')})`).get(...ids).n);
};
async function open(page, value) {
  if (await page.locator('.mobile-menu').isVisible() && !await page.locator('.sidebar.open').count()) {
    await page.locator('.mobile-menu').click();
  }
  await page.getByRole('button', { name: `打开群聊 ${value.name}，`, exact: false }).click();
  await page.locator('.group-conversation').waitFor();
  await page.locator('#chat-composer').waitFor();
}
async function pick(page, member, optionIndex = 0) {
  const field = page.locator('#chat-composer');
  await field.press('End');
  await field.pressSequentially('@');
  const options = page.locator('.mention-picker [role="option"]').filter({
    has: page.getByText(member.name, { exact: true }),
  });
  await options.nth(optionIndex).click();
}
async function send(page) {
  const response = page.waitForResponse(response => response.url().includes('/messages') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  const result = await response;
  assert(result.ok(), `Message response: ${result.status()}`);
  return { body: result.request().postDataJSON(), task: await result.json() };
}
async function verifyTarget(value, sent, expected) {
  const { state, task } = await complete(value, sent.task.taskId);
  const evidence = { sent, task, children: state.delegatedTasks.map(child => ({ taskId: child.taskId, botId: child.botId })) };
  try {
    assert.deepEqual(sent.body.mentions ?? [], expected, 'POST mentions must retain only selected IDs');
    assert.deepEqual(task.groupMentions ?? [], expected, 'Frozen task mentions');
    assert.equal(task.status, 'succeeded', 'Synthetic group task succeeds');
    assert.deepEqual(state.delegatedTasks.filter(child => child.parentTaskId === task.taskId).map(child => child.botId), expected);
  } catch (error) { error.evidence = evidence; throw error; }
  return evidence;
}
const expectedInstance = createHash('sha256').update(realData).digest('hex').slice(0, 16);
try {
  const [status, health] = await Promise.all([api('/api/status'), api('/api/health')]);
  assert.equal(status.mode, 'simulation', 'This regression requires a Faux host');
  assert.equal(status.environment, basename(realData), 'Host data directory must match DAILYBOT_E2E_DATA_DIR');
  assert.equal(health.instance, expectedInstance, 'Host instance must match realpath of DAILYBOT_E2E_DATA_DIR');
  ledger = new DatabaseSync(join(realData, 'product.sqlite'), { readOnly: true });
  browser = await chromium.launch();
  const milo = await bot('Milo', '合成验收：提取事实');
  const cue = await bot('Cue', '合成验收：核对待核项');
  const short = await bot('研究', '合成验收：短名称');
  const long = await bot('研究助手', '合成验收：长名称');
  const sameA = await bot('同名', '合成验收：成员甲');
  const sameB = await bot('同名', '合成验收：成员乙');
  for (const [viewportName, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 375, height: 812 }]]) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    try {
      await context.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      const viewGroups = {
        draft: await group(`${viewportName}-draft`, [milo, cue]),
        alternate: await group(`${viewportName}-alternate`, [milo]),
        replay: await group(`${viewportName}-replay`, [milo, cue]),
        rejected: await group(`${viewportName}-rejected`, [milo, cue]),
        prefix: await group(`${viewportName}-prefix`, [short, long]),
        same: await group(`${viewportName}-same`, [sameA, sameB]),
      };
      await page.goto(base);
      await page.locator('.chat-header').waitFor();
      async function run(name, action) {
        const errorStart = errors.length;
        const entry = { name, viewport: viewportName };
        try {
          entry.evidence = await action();
          const caseErrors = errors.slice(errorStart);
          assert.deepEqual(caseErrors, [], `Unexpected page errors: ${caseErrors.join('; ')}`);
          entry.passed = true;
        } catch (error) {
          entry.evidence = error.evidence;
          entry.passed = false;
          entry.error = String(error);
          report.failures.push({ name, viewport: viewportName, error: String(error) });
        }
        await page.screenshot({ path: join(outDir, `${viewportName}-${name}.png`) });
        report.cases.push(entry);
        console.log(JSON.stringify(entry));
      }
  await run('G1-draft-reload-and-switch', async () => {
    await open(page, viewGroups.draft);
    await pick(page, milo);
    await page.locator('#chat-composer').pressSequentially('合成资料：完成3项，1项待核。');
    const draft = await page.locator('#chat-composer').inputValue();
    await open(page, viewGroups.alternate);
    await open(page, viewGroups.draft);
    assert.equal(await page.locator('#chat-composer').inputValue(), draft, 'Switching groups preserves draft');
    await page.reload();
    await page.locator('.group-conversation').waitFor();
    assert.equal(await page.locator('#chat-composer').inputValue(), draft, 'Reload preserves draft');
    return verifyTarget(viewGroups.draft, await send(page), [milo.botId]);
  });
  await run('G2-unknown-outcome-replay', async () => {
    await open(page, viewGroups.replay);
    const seed = await api(`/api/groups/${viewGroups.replay.groupId}/messages`, {
      requestId: randomUUID(), content: '合成引用资料：完成3项，仍有1项待核。',
    });
    await complete(viewGroups.replay, seed.taskId);
    await page.reload();
    await page.locator('.group-conversation').waitFor();
    await page.locator(`#task-message-${seed.taskId}-user`).hover();
    const reply = page.locator(`#task-message-${seed.taskId}-user`).getByRole('button', { name: '回复这条消息' });
    await reply.focus();
    await reply.press('Enter');
    await pick(page, milo);
    await page.locator('#chat-composer').pressSequentially('仅整理引用资料，保持待核。');
    const draft = await page.locator('#chat-composer').inputValue();
    const routePattern = `**/api/groups/${viewGroups.replay.groupId}/messages`;
    let submitted;
    await page.route(routePattern, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const response = await route.fetch();
      submitted = { body: route.request().postDataJSON(), task: await response.json() };
      await route.abort('failed');
    });
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await waitFor(() => submitted, 'server committed lost response');
    const before = (await complete(viewGroups.replay, submitted.task.taskId)).state;
    const callsBefore = callCount(before);
    await page.unroute(routePattern);
    // An authorization rejection of a retry cannot prove the earlier committed request never happened.
    await page.route(routePattern, route => route.fulfill({
      status: 401, contentType: 'application/json', body: JSON.stringify({ error: '合成设备授权已过期' }),
    }));
    const denied = page.waitForResponse(response => response.status() === 401 && response.url().includes('/messages'));
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await denied;
    await page.unroute(routePattern);
    const changed = await fetch(`${base}/api/groups/${viewGroups.replay.groupId}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: viewGroups.replay.revision, memberBotIds: [cue.botId] }),
    });
    assert(changed.ok, 'Change group members after the uncertain request has completed');
    await page.reload();
    await page.locator('.group-conversation').waitFor();
    await page.locator('#chat-composer').waitFor();
    assert.equal(await page.locator('#chat-composer').inputValue(), draft, 'Unknown outcome retains retry draft');
    const pendingKey = `dailybot.pending.group:${viewGroups.replay.groupId}`;
    const pendingBefore = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), pendingKey);
    assert(pendingBefore, 'Unknown outcome retains pending request record');
    assert.equal(pendingBefore.requestId, submitted.body.requestId, 'Reload retry preserves frozen request ID');
    assert.deepEqual(pendingBefore.mentions ?? [], submitted.body.mentions ?? [], 'Reload retry preserves frozen mentions');
    assert.equal(pendingBefore.quoteMessageId, submitted.body.quoteMessageId, 'Reload retry preserves frozen quote');
    assert.equal(pendingBefore.content, submitted.body.content, 'Reload retry preserves frozen content');
    const lookupUrl = `/api/groups/${viewGroups.replay.groupId}/messages/requests/${encodeURIComponent(submitted.body.requestId)}`;
    let extraPosts = 0;
    const trackPost = request => {
      if (request.url().includes(`/api/groups/${viewGroups.replay.groupId}/messages`) && request.method() === 'POST') {
        extraPosts += 1;
      }
    };
    page.on('request', trackPost);
    const lookupPromise = page.waitForResponse(
      response => response.url().endsWith(lookupUrl) && response.request().method() === 'GET',
    );
    let retriedTask;
    let lookupStatus;
    try {
      await page.getByRole('button', { name: '发送消息', exact: true }).click();
      const lookupRes = await lookupPromise;
      lookupStatus = lookupRes.status();
      assert.equal(lookupStatus, 200, `Lookup response: ${lookupStatus}`);
      retriedTask = await lookupRes.json();
    } finally {
      page.off('request', trackPost);
    }
    assert.equal(extraPosts, 0, 'Lookup reconciliation must not issue a duplicate POST');
    await page.locator('.error-banner').filter({ hasText: '上一条消息之前已经发出' }).waitFor();
    await page.waitForFunction(key => localStorage.getItem(key) === null, pendingKey, { timeout: 3000 });
    await complete(viewGroups.replay, retriedTask.taskId);
    const after = await chat(viewGroups.replay);
    const retried = { requestId: submitted.body.requestId, lookupStatus, pendingBefore, task: retriedTask };
    const evidence = {
      submitted, retried,
      before: {
        tasks: before.tasks.length, messages: before.messages.filter(message => message.role !== 'system').length, calls: callsBefore,
      },
      after: {
        tasks: after.tasks.length, messages: after.messages.filter(message => message.role !== 'system').length, calls: callCount(after),
      },
    };
    try {
      assert.equal(retriedTask.taskId, submitted.task.taskId, 'Retry reuses committed task');
      assert.deepEqual(retriedTask.groupMentions ?? [], submitted.body.mentions ?? [], 'Committed task retains frozen mentions');
      assert.equal(retriedTask.quote?.messageId, submitted.body.quoteMessageId, 'Committed task retains frozen quote');
      assert.deepEqual(evidence.after, evidence.before, 'Retry does not add messages, tasks or model calls');
    } catch (error) { error.evidence = evidence; throw error; }
    return evidence;
  });
  await run('G2-offline-admission-rejection-unblocks-new-message', async () => {
    const value = viewGroups.rejected;
    await open(page, value);
    await pick(page, milo);
    await page.locator('#chat-composer').pressSequentially('这条离线消息不会到服务器。');
    const pattern = `**/api/groups/${value.groupId}/messages`;
    await page.route(pattern, route => route.abort('internetdisconnected'));
    const offline = page.waitForEvent('requestfailed', request => request.url().includes(`/groups/${value.groupId}/messages`));
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    const offlineRequest = await offline;
    const offlineBody = offlineRequest.postDataJSON();
    assert(offlineBody?.requestId, 'Offline group send must carry a requestId');
    await page.locator('.error-banner').waitFor();
    await waitFor(async () => !(await page.locator('#chat-composer').isDisabled()), 'offline group send settles');
    await page.unroute(pattern);
    const key = `dailybot.pending.group:${value.groupId}`;
    const pendingOffline = await page.evaluate(storageKey => JSON.parse(localStorage.getItem(storageKey) ?? 'null'), key);
    assert.equal(pendingOffline?.requestId, offlineBody.requestId, 'Offline send retains frozen requestId');
    const changed = await fetch(`${base}/api/groups/${value.groupId}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: value.revision, memberBotIds: [cue.botId] }),
    });
    assert(changed.ok);
    await page.reload();
    await page.locator('.group-conversation').waitFor();
    await page.locator('#chat-composer').waitFor();
    const lookupUrl = `/api/groups/${value.groupId}/messages/requests/${encodeURIComponent(offlineBody.requestId)}`;
    const lookup404 = page.waitForResponse(
      response => response.url().endsWith(lookupUrl) && response.request().method() === 'GET',
    );
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    const lookupRes = await lookup404;
    assert.equal(lookupRes.status(), 404, 'Offline request was never admitted');
    await page.locator('.error-banner').filter({ hasText: '点名信息已失效' }).waitFor();
    await page.waitForFunction(storageKey => localStorage.getItem(storageKey) === null, key, { timeout: 3000 });
    assert.equal((await chat(value)).tasks.length, 0, 'Rejected request was never admitted');
    await page.locator('#chat-composer').fill('合成验收：恢复后发送一条新消息。');
    const sent = await send(page);
    assert(sent.body.requestId && sent.body.requestId !== offlineBody.requestId, 'New message uses a fresh requestId');
    const result = await verifyTarget(value, sent, []);
    assert.equal((await chat(value)).tasks.length, 1, 'Only the new message creates work');
    return { ...result, abandonedRequestId: offlineBody.requestId };
  });
  await run('G3-prefix-delete-only-short-mention', async () => {
    await open(page, viewGroups.prefix);
    await pick(page, short);
    await pick(page, long);
    await page.locator('#chat-composer').pressSequentially('只核对待核项。');
    const field = page.locator('#chat-composer');
    await field.focus();
    await field.evaluate((element, length) => element.setSelectionRange(0, length), `@${short.name} `.length);
    await field.press('Backspace');
    assert((await field.inputValue()).startsWith(`@${long.name} `), 'Only longer mention remains');
    return verifyTarget(viewGroups.prefix, await send(page), [long.botId]);
  });
  await run('G3-same-name-keeps-selected-id', async () => {
    await open(page, viewGroups.same);
    await pick(page, sameA);
    await pick(page, sameB, sameA.name === sameB.name ? 1 : 0);
    const field = page.locator('#chat-composer');
    await field.focus();
    await field.evaluate((element, length) => element.setSelectionRange(0, length), `@${sameA.name} `.length);
    await field.press('Backspace');
    await page.locator('#chat-composer').pressSequentially('仅选中的成员回答。');
    return verifyTarget(viewGroups.same, await send(page), [sameB.botId]);
  });
    } finally {
      await context.close();
    }
  }
} catch (error) {
  report.failures.push({ name: 'setup', error: String(error) });
  throw error;
} finally {
  await browser?.close();
  ledger?.close();
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(outDir, 'group-reliability.json'), JSON.stringify(report, null, 2));
  if (report.failures.length) process.exitCode = 1;
}
