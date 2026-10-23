import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Run only against an isolated synthetic host. DAILYBOT_E2E_DATA_DIR supplies read-only call-ledger evidence.
// pw-local --project <repo> node scripts/e2e/e2e-group-reliability.mjs <output directory>
const base = process.env.DAILYBOT_E2E_BASE;
const dataDir = process.env.DAILYBOT_E2E_DATA_DIR;
const outDir = process.argv[2];
assert(base && dataDir && outDir, 'Set DAILYBOT_E2E_BASE, DAILYBOT_E2E_DATA_DIR and an output directory');
assert(/^https?:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base), 'An explicit isolated loopback host is required');
assert(resolve(dataDir).startsWith('/tmp/') || resolve(dataDir).startsWith('/private/tmp/'), 'Only temporary data is allowed');
mkdirSync(outDir, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const ledger = new DatabaseSync(join(dataDir, 'product.sqlite'), { readOnly: true });
const browser = await chromium.launch();
const report = { base, simulation: true, startedAt: new Date().toISOString(), cases: [], failures: [] };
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
assert.equal((await api('/api/status')).mode, 'simulation', 'This regression requires a Faux host');
const milo = await bot('Milo', '合成验收：提取事实');
const cue = await bot('Cue', '合成验收：核对待核项');
const short = await bot('研究', '合成验收：短名称');
const long = await bot('研究助手', '合成验收：长名称');
const sameA = await bot('同名', '合成验收：成员甲');
const sameB = await bot('同名', '合成验收：成员乙');
for (const [viewportName, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 375, height: 812 }]]) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await context.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  const page = await context.newPage();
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
    const entry = { name, viewport: viewportName };
    try { entry.evidence = await action(); entry.passed = true; }
    catch (error) {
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
    assert.equal(await page.locator('#chat-composer').inputValue(), draft, 'Unknown outcome retains retry draft');
    const retried = await send(page);
    await complete(viewGroups.replay, retried.task.taskId);
    const after = await chat(viewGroups.replay);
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
      assert.deepEqual(retried.body, submitted.body, 'Reload retry preserves frozen request ID, mentions and quote');
      assert.equal(retried.task.taskId, submitted.task.taskId, 'Retry reuses committed task');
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
    await offline;
    await page.unroute(pattern);
    const changed = await fetch(`${base}/api/groups/${value.groupId}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: value.revision, memberBotIds: [cue.botId] }),
    });
    assert(changed.ok);
    await page.reload();
    const rejected = page.waitForResponse(response => response.status() === 403 && response.url().includes('/messages'));
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    const denied = await rejected;
    assert.match((await denied.json()).error, /只能 @ 本群的成员/u);
    const key = `dailybot.pending.group:${value.groupId}`;
    await page.waitForFunction(key => localStorage.getItem(key) === null, key, { timeout: 3000 });
    assert.equal((await chat(value)).tasks.length, 0, 'Rejected request was never admitted');
    await page.locator('#chat-composer').fill('合成验收：恢复后发送一条新消息。');
    const sent = await send(page);
    const result = await verifyTarget(value, sent, []);
    assert.equal((await chat(value)).tasks.length, 1, 'Only the new message creates work');
    return result;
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
  await context.close();
}
await browser.close();
ledger.close();
report.finishedAt = new Date().toISOString();
writeFileSync(join(outDir, 'group-reliability.json'), JSON.stringify(report, null, 2));
if (report.failures.length) process.exitCode = 1;
