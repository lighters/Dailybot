import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-10 & #130: plan runs newest-first, single/group openTask focus & scroll after mobile panel close, missing targets,
// manual close focus return, and fast chat-switch / cancel / re-open race safety across 1280 / 1920 / 375.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
assert(seed?.meeting && seed?.main && out, 'Usage: node e2e-routine-runs.mjs <seed JSON> <out dir>');
assert(/^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use an isolated loopback Faux host');
const READ_MS = 5000;
const WAIT_MS = 30_000;
const POLL_MS = 100;
const marker = Math.random().toString(36).slice(2, 6);
const results = {};
const failures = [];
let browser;

async function api(method, path, expectedStatus, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    signal: AbortSignal.timeout(READ_MS),
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  assert.equal(response.status, expectedStatus, `${method} ${path}: ${response.status}`);
  return response.json();
}

async function settled(taskId) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const task = await api('GET', `/api/tasks/${taskId}`, 200);
    if (['succeeded', 'failed', 'cancelled'].includes(task.status)) return task;
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`run ${taskId} did not settle`);
}

async function manualRun(routine, requestId) {
  const admitted = await api('POST', `/api/bots/${seed.meeting}/routines/${routine.id}/run`, 202, { requestId });
  assert.equal(admitted.botId, seed.meeting);
  assert.equal(admitted.routineExecution?.routineId, routine.id);
  assert.equal(admitted.routineExecution?.manual, true);
  const task = await settled(admitted.taskId);
  assert.equal(task.status, 'succeeded');
  assert.equal(task.botId, seed.meeting);
  assert.equal(task.routineExecution?.routineId, routine.id);
  assert.equal(task.routineExecution?.manual, true);
  assert.equal(task.model?.mode, 'simulation');
  return task;
}

const openPlanRow = async (page, targetName) => {
  const plans = page.locator('section.panel-group').filter({ has: page.locator('h3').getByText('计划', { exact: true }) });
  const row = plans.locator('button.panel-row-main').filter({
    has: page.locator('.panel-row-title').getByText(targetName, { exact: true }),
  });
  await row.waitFor();
  assert.equal(await row.count(), 1, `Expected unique plan button for ${targetName}`);
  await row.click();
  await page.locator('.routine-last-run').waitFor();
};

const assertFocusedMessage = async (page, name, taskId, part = 'assistant') => {
  if (name === 'phone') await page.locator('.side-panel').waitFor({ state: 'detached' });
  else assert.equal(await page.locator('.side-panel').count(), 1, `Expected panel open on ${name}`);
  await page.waitForFunction(targetId => {
    const node = document.getElementById(targetId);
    if (!node || document.activeElement !== node) return false;
    const rect = node.getBoundingClientRect();
    const box = node.closest('.messages')?.getBoundingClientRect();
    if (!box) return false;
    return rect.bottom > Math.max(0, box.top) && rect.top < Math.min(innerHeight, box.bottom);
  }, `task-message-${taskId}-${part}`);
};

const openTargetBot = async (page, name, botId, botName) => {
  if (name === 'phone') await page.locator('.mobile-menu').click();
  const botItem = page.locator(`.bot-item[data-bot-id="${botId}"]`);
  await botItem.waitFor();
  assert.equal(await botItem.count(), 1);
  await botItem.click();
  await page.locator('.bot-heading strong', { hasText: botName }).waitFor();
};

const openTargetGroup = async (page, name, groupName) => {
  if (name === 'phone') await page.locator('.mobile-menu').click();
  const groupItem = page.locator(`.group-item[aria-label^="打开群聊 ${groupName}"]`);
  await groupItem.waitFor();
  assert.equal(await groupItem.count(), 1);
  await groupItem.click();
  await page.locator('.group-heading strong', { hasText: groupName }).waitFor();
};

const assertManualCloseFocus = async (page, headingSelector) => {
  await page.locator(headingSelector).click();
  await page.locator('.side-panel').waitFor();
  await page.locator('.side-panel button[aria-label="关闭面板"]').click();
  await page.locator('.side-panel').waitFor({ state: 'detached' });
  await page.waitForFunction(sel => document.activeElement === document.querySelector(sel), headingSelector);
};

const settleFrames = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
const releaseReads = new WeakMap();
async function closeContext(page, context) {
  releaseReads.get(page)?.();
  await page.unrouteAll({ behavior: 'wait' });
  await context.close();
}

async function newIsolatedPage(width, errors) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return { context, page };
}

async function runMissingTargetCheck(name, width, planName, run3Id, groupName, gRun1Prompt) {
  const errors = [];
  const { context, page } = await newIsolatedPage(width, errors);
  try {
    // Synthetic read-fixture mock: omit target task messages/tasks from /chat so NOT_IN_CHAT triggers.
    await page.route(`**/api/bots/${seed.meeting}/chat*`, async route => {
      const response = await route.fetch();
      const body = await response.json();
      body.messages = body.messages.filter(m => m.taskId !== run3Id);
      body.tasks = body.tasks.filter(t => t.taskId !== run3Id);
      await route.fulfill({ response, json: body });
    });
    await page.goto(base);
    await openTargetBot(page, name, seed.meeting, '会议助手');
    await page.locator('.bot-heading').click();
    await openPlanRow(page, planName);
    await page.locator('.routine-last-run').getByRole('button', { name: '查看运行结果', exact: true }).click();
    await page.locator('[role="alert"]', { hasText: '在聊天里没有找到这条回复' }).waitFor();
    if (name === 'phone') {
      await page.locator('.side-panel').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.activeElement === document.querySelector('.bot-heading'));
    } else {
      assert.equal(await page.locator('.side-panel').count(), 1);
      await page.waitForFunction(() => Boolean(document.activeElement?.closest('.side-panel')));
    }

    await page.unrouteAll({ behavior: 'wait' });
    await page.route('**/api/groups/*/chat*', async route => {
      const response = await route.fetch();
      const body = await response.json();
      body.messages = body.messages.filter(m => !m.content?.includes(gRun1Prompt));
      await route.fulfill({ response, json: body });
    });
    await openTargetGroup(page, name, groupName);
    await page.locator('.group-heading').click();
    await page.locator('button.panel-more').click();
    const row = page.locator('.side-panel button.panel-row').filter({ hasText: gRun1Prompt });
    await row.waitFor();
    await row.click();
    await page.locator('[role="alert"]', { hasText: '在更早的记录里' }).waitFor();
    if (name === 'phone') {
      await page.locator('.side-panel').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.activeElement === document.querySelector('.group-heading'));
    } else {
      assert.equal(await page.locator('.side-panel').count(), 1);
      await page.waitForFunction(() => Boolean(document.activeElement?.closest('.side-panel')));
    }
    assert.equal(errors.length, 0, `Unexpected pageerror: ${errors.join('; ')}`);
    return { ok: true };
  } finally {
    await closeContext(page, context);
  }
}

async function holdSingleWidened(page, run1Id) {
  let releaseWidened;
  let widenedStarted;
  const widenedPromise = new Promise(resolve => { releaseWidened = resolve; });
  releaseReads.set(page, releaseWidened);
  const startedPromise = new Promise(resolve => { widenedStarted = resolve; });
  await page.route(`**/api/bots/${seed.meeting}/chat*`, async route => {
    const url = new URL(route.request().url());
    const response = await route.fetch();
    const body = await response.json();
    if (url.searchParams.has('limit')) {
      widenedStarted();
      await widenedPromise;
      await route.fulfill({ response, json: body });
      return;
    }
    // Synthetic read-fixture: omit run1 from first page so openTask triggers ?limit=1000 read.
    body.hasMore = true;
    body.messages = body.messages.filter(m => m.taskId !== run1Id);
    body.tasks = body.tasks.map(t => (t.taskId === run1Id ? { ...t, routineResult: undefined } : t));
    await route.fulfill({ response, json: body });
  });
  const widenedResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === `/api/bots/${seed.meeting}/chat` && url.searchParams.has('limit');
  });
  return { releaseWidened, startedPromise, widenedResponse };
}

async function holdGroupChat(page) {
  let releaseGroupChat;
  let groupChatStarted;
  const groupPromise = new Promise(resolve => { releaseGroupChat = resolve; });
  releaseReads.set(page, releaseGroupChat);
  const startedPromise = new Promise(resolve => { groupChatStarted = resolve; });
  await page.route('**/api/groups/*/chat*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    groupChatStarted();
    await groupPromise;
    await route.fulfill({ response, json: body });
  });
  const groupResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname.startsWith('/api/groups/') && url.pathname.endsWith('/chat');
  });
  return { releaseGroupChat, startedPromise, groupResponse };
}

async function openDelayedSingleRun(page, name, planName, startedPromise) {
  await page.goto(base);
  await openTargetBot(page, name, seed.meeting, '会议助手');
  await page.locator('.bot-heading').click();
  await openPlanRow(page, planName);
  await page.locator('.routine-runs summary').click();
  await page.locator('.routine-runs ul li').nth(1).getByRole('button', { name: '查看', exact: true }).click();
  await startedPromise;
}

async function openDelayedGroupRun(page, name, groupName, gRun1Prompt, startedPromise) {
  await page.goto(base);
  await openTargetGroup(page, name, groupName);
  await startedPromise;
  await page.locator('.group-heading').click();
  await page.locator('button.panel-more').click();
  const row = page.locator('.side-panel button.panel-row').filter({ hasText: gRun1Prompt });
  await row.waitFor();
  await row.click();
}

async function runRaceChecks(planName, run1Id, groupName, gRun1Prompt, gRun1Id) {
  const errors = [];
  // Race 1 (phone 375): re-open panel while widened ?limit=1000 fetch is in flight -> no late focus theft.
  {
    const { context, page } = await newIsolatedPage(375, errors);
    try {
      const { releaseWidened, startedPromise, widenedResponse } = await holdSingleWidened(page, run1Id);
      await openDelayedSingleRun(page, 'phone', planName, startedPromise);
      await page.locator('.side-panel').waitFor({ state: 'detached' });
      await page.locator('.bot-heading').click();
      await page.locator('.side-panel').waitFor();
      releaseWidened();
      await widenedResponse;
      await page.locator(`#task-message-${run1Id}-assistant`).waitFor({ state: 'attached' });
      await settleFrames(page);
      const activeId = await page.evaluate(() => document.activeElement?.id ?? '');
      const insidePanel = await page.evaluate(() => Boolean(document.activeElement?.closest('.side-panel')));
      assert.notEqual(activeId, `task-message-${run1Id}-assistant`);
      assert.equal(insidePanel, true, 'Focus must remain in re-opened side panel');
    } finally {
      await closeContext(page, context);
    }
  }
  // Race 2 (desktop 1280): fast chat switch + cancel (Escape) while widened ?limit=1000 fetch is held.
  for (const mode of ['switch', 'cancel']) {
    const { context, page } = await newIsolatedPage(1280, errors);
    try {
      const { releaseWidened, startedPromise, widenedResponse } = await holdSingleWidened(page, run1Id);
      await openDelayedSingleRun(page, 'desktop', planName, startedPromise);
      if (mode === 'switch') {
        await page.locator(`.bot-item[data-bot-id="${seed.main}"]`).click();
        await page.locator('.bot-heading strong', { hasText: 'Daily' }).waitFor();
        await page.locator(`.bot-item[data-bot-id="${seed.meeting}"]`).click();
        await page.locator('.bot-heading strong', { hasText: '会议助手' }).waitFor();
      } else {
        await page.keyboard.press('Escape');
        await page.locator('.side-panel').waitFor({ state: 'detached' });
      }
      releaseWidened();
      await widenedResponse;
      if (mode === 'cancel') await page.locator(`#task-message-${run1Id}-assistant`).waitFor({ state: 'attached' });
      await settleFrames(page);
      const activeId = await page.evaluate(() => document.activeElement?.id ?? '');
      assert.notEqual(activeId, `task-message-${run1Id}-assistant`, `${mode} must cancel stale pendingOpen`);
    } finally {
      await closeContext(page, context);
    }
  }
  // Race 3 (phone 375): group chat late-arrival guard — re-open panel before held /groups/:id/chat resolves.
  {
    const { context, page } = await newIsolatedPage(375, errors);
    try {
      const { releaseGroupChat, startedPromise, groupResponse } = await holdGroupChat(page);
      await openDelayedGroupRun(page, 'phone', groupName, gRun1Prompt, startedPromise);
      await page.locator('.side-panel').waitFor({ state: 'detached' });
      await page.locator('.group-heading').click();
      await page.locator('.side-panel').waitFor();
      releaseGroupChat();
      await groupResponse;
      await page.locator(`#task-message-${gRun1Id}-user`).waitFor({ state: 'attached' });
      await settleFrames(page);
      const activeId = await page.evaluate(() => document.activeElement?.id ?? '');
      const insidePanel = await page.evaluate(() => Boolean(document.activeElement?.closest('.side-panel')));
      assert.notEqual(activeId, `task-message-${gRun1Id}-user`);
      assert.equal(insidePanel, true, 'Group focus must not steal focus from re-opened panel');
    } finally {
      await closeContext(page, context);
    }
  }
  // Race 4 (single chat): open drawer (375) / settings (1280) while widened fetch is held -> lands -> close -> no focus theft.
  for (const [mode, width] of [['drawer', 375], ['settings', 1280]]) {
    const { context, page } = await newIsolatedPage(width, errors);
    try {
      const { releaseWidened, startedPromise, widenedResponse } = await holdSingleWidened(page, run1Id);
      await openDelayedSingleRun(page, width <= 800 ? 'phone' : 'desktop', planName, startedPromise);
      if (mode === 'drawer') {
        await page.locator('.side-panel').waitFor({ state: 'detached' });
        await page.locator('.mobile-menu').click();
        await page.locator('.sidebar.open').waitFor();
      } else {
        await page.locator('[aria-label^="账户与设置"]').click();
        await page.locator('.account-menu [role="menuitem"]', { hasText: '设置' }).click();
        await page.locator('.settings-dialog').waitFor();
      }
      releaseWidened();
      await widenedResponse;
      await page.locator(`#task-message-${run1Id}-assistant`).waitFor({ state: 'attached' });
      await settleFrames(page);
      const modalSelector = mode === 'drawer' ? '.sidebar.open' : '.settings-dialog';
      const activeWhileOpen = await page.evaluate(sel => ({
        id: document.activeElement?.id ?? '',
        inModal: Boolean(document.activeElement?.closest(sel)),
      }), modalSelector);
      assert.notEqual(activeWhileOpen.id, `task-message-${run1Id}-assistant`);
      assert.equal(activeWhileOpen.inModal, true, `Focus must stay inside ${mode} when widened response lands`);
      if (mode === 'drawer') {
        await page.keyboard.press('Escape');
        await page.locator('.sidebar.open').waitFor({ state: 'detached' });
      } else {
        await page.locator('.settings-close').click();
        await page.locator('.settings-dialog').waitFor({ state: 'detached' });
      }
      await settleFrames(page);
      const afterClose = await page.evaluate(() => ({
        id: document.activeElement?.id ?? '',
        inMessages: Boolean(document.activeElement?.closest('.messages')),
      }));
      assert.notEqual(afterClose.id, `task-message-${run1Id}-assistant`, `Closing ${mode} must not jump focus to old run`);
      assert.equal(afterClose.inMessages, false, `Closing ${mode} must not leave focus in single chat messages`);
    } finally {
      await closeContext(page, context);
    }
  }
  // Race 5 (group chat): open drawer (375) / settings (1280) while /groups/:id/chat is held -> lands -> close -> no focus theft.
  for (const [mode, width] of [['drawer', 375], ['settings', 1280]]) {
    const { context, page } = await newIsolatedPage(width, errors);
    try {
      const { releaseGroupChat, startedPromise, groupResponse } = await holdGroupChat(page);
      await openDelayedGroupRun(page, width <= 800 ? 'phone' : 'desktop', groupName, gRun1Prompt, startedPromise);
      if (mode === 'drawer') {
        await page.locator('.side-panel').waitFor({ state: 'detached' });
        await page.locator('.mobile-menu').click();
        await page.locator('.sidebar.open').waitFor();
      } else {
        await page.locator('[aria-label^="账户与设置"]').click();
        await page.locator('.account-menu [role="menuitem"]', { hasText: '设置' }).click();
        await page.locator('.settings-dialog').waitFor();
      }
      releaseGroupChat();
      await groupResponse;
      await page.locator(`#task-message-${gRun1Id}-user`).waitFor({ state: 'attached' });
      await settleFrames(page);
      const modalSelector = mode === 'drawer' ? '.sidebar.open' : '.settings-dialog';
      const activeWhileOpen = await page.evaluate(sel => ({
        id: document.activeElement?.id ?? '',
        inModal: Boolean(document.activeElement?.closest(sel)),
      }), modalSelector);
      assert.notEqual(activeWhileOpen.id, `task-message-${gRun1Id}-user`);
      assert.equal(activeWhileOpen.inModal, true, `Focus must stay inside ${mode} when group chat lands`);
      if (mode === 'drawer') {
        await page.keyboard.press('Escape');
        await page.locator('.sidebar.open').waitFor({ state: 'detached' });
      } else {
        await page.locator('.settings-close').click();
        await page.locator('.settings-dialog').waitFor({ state: 'detached' });
      }
      await settleFrames(page);
      const afterClose = await page.evaluate(() => ({
        id: document.activeElement?.id ?? '',
        inMessages: Boolean(document.activeElement?.closest('.messages')),
      }));
      assert.notEqual(afterClose.id, `task-message-${gRun1Id}-user`, `Closing ${mode} must not jump focus to old group run`);
      assert.equal(afterClose.inMessages, false, `Closing ${mode} must not leave focus in group chat messages`);
    } finally {
      await closeContext(page, context);
    }
  }
  assert.equal(errors.length, 0, `Unexpected race pageerror: ${errors.join('; ')}`);
  return { ok: true };
}

try {
  const initialStatus = await api('GET', '/api/status', 200);
  assert.equal(initialStatus.mode, 'simulation');
  // Two days ahead in Asia/Shanghai ensures the weekly calendar schedule never auto-fires during the test.
  const shanghaiDay = new Date(Date.now() + 8 * 3_600_000).getUTCDay();
  const schedule = { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [(shanghaiDay + 2) % 7], times: ['17:00'] };
  const planName = `合成周报 ${marker}`;
  const otherName = `对照计划 ${marker}`;
  const plan = await api('POST', `/api/bots/${seed.meeting}/routines`, 201, {
    name: planName, prompt: `合成检查：出周报（${marker}）`, requestId: `runs-${marker}`, schedule,
  });
  const other = await api('POST', `/api/bots/${seed.meeting}/routines`, 201, {
    name: otherName, prompt: `合成检查：对照运行（${marker}）`, requestId: `other-${marker}`, schedule,
  });
  assert.equal(plan.botId, seed.meeting);
  assert.equal(other.botId, seed.meeting);
  assert.notEqual(plan.id, other.id);
  assert(Date.parse(plan.nextRunAt) > Date.now() + 20 * 3_600_000, 'target schedule must remain in the future');

  const run1 = await manualRun(plan, `r1-${marker}`);
  const otherRun = await manualRun(other, `other-run-${marker}`);
  const run2 = await manualRun(plan, `r2-${marker}`);
  const run3 = await manualRun(plan, `r3-${marker}`);
  const runIds = [run1.taskId, run2.taskId, run3.taskId];
  assert.equal(new Set([...runIds, otherRun.taskId]).size, 4);
  assert(run1.createdAt < otherRun.createdAt && otherRun.createdAt < run2.createdAt && run2.createdAt < run3.createdAt);

  const detailsBefore = await api('GET', `/api/bots/${seed.meeting}/details`, 200);
  const savedPlan = detailsBefore.routines.find(routine => routine.id === plan.id);
  assert.equal(savedPlan?.lastTaskId, run3.taskId);
  assert.equal(savedPlan?.nextRunAt, plan.nextRunAt);
  assert.equal(detailsBefore.routines.find(routine => routine.id === other.id)?.lastTaskId, otherRun.taskId);
  const chatBefore = await api('GET', `/api/bots/${seed.meeting}/chat`, 200);
  const planChatIds = new Set(chatBefore.tasks.filter(t => t.routineExecution?.routineId === plan.id).map(t => t.taskId));
  assert.equal(planChatIds.size, 3);
  assert(runIds.every(id => planChatIds.has(id)));
  assert(chatBefore.tasks.some(t => t.taskId === otherRun.taskId));

  const groupName = `运行聚焦组 ${marker}`;
  const group = await api('POST', '/api/groups', 201, {
    requestId: `grp-${marker}`, name: groupName, memberBotIds: [seed.meeting],
  });
  const gRun1Prompt = `群聊聚焦第一条 ${marker}`;
  const gRun1 = await api('POST', `/api/groups/${group.groupId}/messages`, 202, {
    content: gRun1Prompt, requestId: `g1-${marker}`,
  });
  await settled(gRun1.taskId);
  for (const idx of [2, 3, 4]) {
    const extra = await api('POST', `/api/groups/${group.groupId}/messages`, 202, {
      content: `群聊后续消息 ${idx}（${marker}）`, requestId: `g${idx}-${marker}`,
    });
    await settled(extra.taskId);
  }

  browser = await chromium.launch(
    process.env.DAILYBOT_E2E_CHROME ? { executablePath: process.env.DAILYBOT_E2E_CHROME } : undefined,
  );
  for (const [name, width] of [['desktop', 1280], ['wide', 1920], ['phone', 375]]) {
    let context;
    const errors = [];
    let stage = 'open';
    let page;
    try {
      ({ context, page } = await newIsolatedPage(width, errors));
      await page.goto(base);
      await openTargetBot(page, name, seed.meeting, '会议助手');
      await page.locator(`#task-message-${run3.taskId}-assistant`).waitFor();

      stage = 'manual-close-bot';
      await assertManualCloseFocus(page, '.bot-heading');

      const openPlanEditor = async targetName => {
        assert.equal(await page.locator('.bot-heading').count(), 1);
        await page.locator('.bot-heading').click();
        await openPlanRow(page, targetName);
      };
      await openPlanEditor(planName);
      const lastRunBox = page.locator('.routine-last-run');
      await lastRunBox.locator('.reply-state.succeeded').waitFor();
      const openLastBtn = lastRunBox.getByRole('button', { name: '查看运行结果', exact: true });
      assert.equal(await openLastBtn.count(), 1);
      const runs = page.locator('.routine-runs');
      await runs.waitFor();
      assert.equal(await runs.count(), 1);
      const summaryText = await runs.locator('summary').innerText();
      assert.equal(summaryText, '更早的运行（最近 2 次）');
      await runs.locator('summary').click();
      const items = runs.locator('ul li');
      await items.first().waitFor();
      assert.equal(await items.count(), 2);
      // Frame the 最近运行 box and the list together.
      await lastRunBox.evaluate(node => node.scrollIntoView({ block: 'start' }));
      await page.evaluate(() => document.fonts.ready);
      const rows = await items.allInnerTexts();
      assert(rows.every(text => text.includes('手动')), `Unexpected row text: ${rows}`);
      assert.equal(await items.locator('.reply-state.succeeded').count(), 2);
      const overflowEdit = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: `${out}/routine-runs-${name}-20261022.png`, animations: 'disabled' });

      stage = `history-first:${run2.taskId}`;
      await items.nth(0).getByRole('button', { name: '查看', exact: true }).click();
      await assertFocusedMessage(page, name, run2.taskId);
      if (name === 'phone') {
        await openPlanEditor(planName);
        await runs.locator('summary').click();
      }
      stage = `history-second:${run1.taskId}`;
      await items.nth(1).getByRole('button', { name: '查看', exact: true }).click();
      await assertFocusedMessage(page, name, run1.taskId);
      await page.screenshot({ path: `${out}/routine-focused-${name}.png`, animations: 'disabled' });
      if (name === 'phone') await openPlanEditor(planName);
      stage = `latest:${run3.taskId}`;
      await openLastBtn.click();
      await assertFocusedMessage(page, name, run3.taskId);

      if (name === 'phone') await page.locator('.bot-heading').click();
      else await page.getByRole('button', { name: '返回详情', exact: true }).click();
      await openPlanRow(page, otherName);
      await page.locator('.routine-last-run .reply-state.succeeded').waitFor();
      assert.equal(await page.locator('.routine-runs').count(), 0);
      await page.locator('.side-panel button[aria-label="关闭面板"]').click();
      await page.locator('.side-panel').waitFor({ state: 'detached' });

      stage = `group:${gRun1.taskId}`;
      await openTargetGroup(page, name, groupName);
      await page.locator(`#task-message-${gRun1.taskId}-user`).waitFor();
      await assertManualCloseFocus(page, '.group-heading');
      await page.locator('.group-heading').click();
      await page.locator('button.panel-more').click();
      const groupRow = page.locator('.side-panel button.panel-row').filter({ hasText: gRun1Prompt });
      await groupRow.waitFor();
      await groupRow.click();
      await assertFocusedMessage(page, name, gRun1.taskId, 'user');
      await page.screenshot({ path: `${out}/group-focused-${name}.png`, animations: 'disabled' });

      const overflowAfter = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const overflow = Math.max(overflowEdit, overflowAfter);
      results[name] = { summary: summaryText, rows, runIds, otherTaskId: otherRun.taskId, groupTaskId: gRun1.taskId, overflow, errors };
      if (overflow > 0 || errors.length) failures.push(name);
    } catch (error) {
      failures.push(name);
      const focus = await page?.evaluate(() => ({
        activeId: document.activeElement?.id, activeTag: document.activeElement?.tagName,
        panel: Boolean(document.querySelector('.side-panel')),
      }));
      results[name] = { stage, focus, errors, failure: error instanceof Error ? error.message : String(error) };
    } finally {
      await context?.close();
    }
  }

  results.missingPhone = await runMissingTargetCheck('phone', 375, planName, run3.taskId, groupName, gRun1Prompt);
  results.missingDesktop = await runMissingTargetCheck('desktop', 1280, planName, run3.taskId, groupName, gRun1Prompt);
  results.races = await runRaceChecks(planName, run1.taskId, groupName, gRun1Prompt, gRun1.taskId);

  assert.equal((await api('GET', '/api/status', 200)).liveRequests, initialStatus.liveRequests);
  const finalPlan = (await api('GET', `/api/bots/${seed.meeting}/details`, 200)).routines.find(r => r.id === plan.id);
  assert.equal(finalPlan?.lastTaskId, run3.taskId);
  assert.equal(finalPlan?.nextRunAt, plan.nextRunAt);
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  try {
    await browser?.close();
  } catch (error) {
    failures.push(`Cleanup: ${String(error)}`);
  }
  writeFileSync(`${out}/routine-runs-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
}
console.log(JSON.stringify({ results, failures }));
process.exitCode = failures.length ? 1 : 0;
