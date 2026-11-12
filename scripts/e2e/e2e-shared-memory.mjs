import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use an isolated loopback Faux host');
const MEMORY = '称呼我小林（合成验收）';
const IMPORTED = ['在上海工作（合成验收）', '写作偏好：先结论后细节（合成验收）'];
const CARD_MEMORY = '周五下午不安排会议（合成验收）';
const TITLE = '共用记忆';
const MEMORY_NAV_INDEX = 8;
const WAIT_MS = 30_000;
const POLL_MS = 100;
const READ_MS = 5000;
const results = { receipts: [] };
const failures = [];
const allErrors = [];
let browser;
let mainBot;
async function get(path) {
  const response = await fetch(base + path, { signal: AbortSignal.timeout(READ_MS) });
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  return response.json();
}
async function until(read, reason) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise(accept => setTimeout(accept, POLL_MS));
  }
  throw new Error(reason);
}
function receipt(page, path, content) {
  return page.waitForResponse(response => response.url() === base + path && response.request().method() === 'POST'
    && (content === undefined || response.request().postDataJSON()?.content === content));
}
async function accepted(pending, status) {
  const response = await pending;
  assert.equal(response.status(), status);
  results.receipts.push({ path: new URL(response.url()).pathname, status });
  return response.json();
}
async function memories(expected) {
  const rows = (await get('/api/memories')).memories;
  assert.deepEqual(rows.map(memory => memory.content), expected);
  assert.equal(new Set(rows.map(memory => memory.id)).size, expected.length, 'Each shared memory has one unique identity');
  for (const memory of rows) assert.equal(memory.revision, 1);
  return rows;
}
const snapshot = rows => rows.map(memory => ({ id: memory.id, content: memory.content, revision: 1, shared: true }));
async function shot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${out}/${name}`, animations: 'disabled' });
}
async function open(width, height) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); allErrors.push(error.message); });
  await page.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', id);
  }, mainBot.botId);
  await page.goto(`${base}/#settings/memory`);
  await page.waitForFunction(() => {
    const button = document.querySelector('.settings-memory .settings-add-actions button');
    return Boolean(button && !button.disabled);
  });
  return { page, errors };
}
try {
  const initialStatus = await get('/api/status');
  assert.equal(initialStatus.mode, 'simulation');
  const bots = (await get('/api/bots')).bots;
  const main = bots.find(bot => bot.isMain);
  assert(main);
  mainBot = main;
  await memories([]);
  browser = await chromium.launch();
  // The original desktop form saves one memory; the first delete click only asks for confirmation.
  {
    const { page, errors } = await open(1280, 720);
    await page.getByText('还没有共用的记忆。', { exact: true }).waitFor();
    results.title = await page.locator('#settings-section-title').innerText();
    results.emptyText = await page.locator('.settings-memory').innerText();
    await shot(page, 'shared-memory-empty-1280.png');
    await page.getByRole('button', { name: '添加记忆', exact: true }).click();
    await page.locator('.settings-memory textarea').fill(MEMORY);
    const saving = receipt(page, '/api/memories', MEMORY);
    await page.getByRole('button', { name: '保存记忆', exact: true }).click();
    const saved = await accepted(saving, 201);
    assert.equal(saved.content, MEMORY);
    assert.equal(saved.revision, 1);
    await page.locator('.settings-memory .settings-row strong').first().waitFor();
    const rows = await memories([MEMORY]);
    assert.equal(rows[0].id, saved.id);
    results.saved = rows.map(memory => memory.content);
    await page.locator('.settings-memory button[aria-label^="删除记忆"]').click();
    results.confirmShown = await page.getByRole('button', { name: '确认删除（所有助手）', exact: true }).isVisible();
    await shot(page, 'shared-memory-delete-confirm-1280.png');
    results.afterOneClick = (await memories([MEMORY])).length;
    assert.equal((await get('/api/memories')).memories[0].id, saved.id);
    results.errors1280 = errors;
  }
  for (const [name, width, height] of [['1280', 1280, 720], ['1920', 1920, 1080], ['375', 375, 812]]) {
    const { page, errors } = await open(width, height);
    await page.locator('.settings-memory .settings-row strong').first().waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const smallest = await page.locator('.settings-memory').evaluate(element => Math.min(...[...element.querySelectorAll('*')]
      .filter(node => [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim()))
      .map(node => parseFloat(getComputedStyle(node).fontSize))));
    const nav = await page.locator('.settings-nav button').allInnerTexts();
    assert.equal(await page.locator('#settings-section-title').innerText(), TITLE);
    assert.equal(await page.locator('.settings-nav button[aria-current="page"]').innerText(), TITLE);
    assert.equal(nav.filter(value => value.trim() === TITLE).length, 1);
    await shot(page, `shared-memory-${name}.png`);
    results[name] = { overflow, smallest, nav, errors };
    if (overflow > 0 || smallest < 11 || nav[MEMORY_NAV_INDEX]?.trim() !== TITLE || errors.length) failures.push(name);
  }
  // Paste and review the original synthetic AI answer; do not use the clipboard button.
  {
    const { page, errors } = await open(1280, 720);
    await page.getByRole('button', { name: '从其他 AI 导入', exact: true }).click();
    await page.locator('.settings-memory textarea').fill([
      '以下是我记得的：', ...IMPORTED.map(content => `- ${content}`), '- 密码：hunter2', `- ${MEMORY}`,
    ].join('\n'));
    await shot(page, 'shared-memory-import-paste-1280.png');
    await page.getByRole('button', { name: '整理', exact: true }).click();
    await page.locator('.settings-memory input[type=checkbox]').first().waitFor();
    results.importLines = await page.locator('.settings-memory label.check-row').allInnerTexts();
    assert.deepEqual(results.importLines, IMPORTED);
    results.importFocus = await page.evaluate(() => document.activeElement?.textContent ?? '');
    results.importNote = await page.locator('.settings-memory .connector-form .settings-note').first().innerText();
    await shot(page, 'shared-memory-import-review-1280.png');
    const importing = IMPORTED.map(content => receipt(page, '/api/memories', content));
    await page.getByRole('button', { name: '添加选中的 2 条', exact: true }).click();
    for (const pending of importing) await accepted(pending, 201);
    await page.getByRole('button', { name: '从其他 AI 导入', exact: true }).waitFor();
    results.afterImport = (await memories([MEMORY, ...IMPORTED])).map(memory => memory.content);
    results.errorsImport = errors;
  }
  const beforeCard = await memories([MEMORY, ...IMPORTED]);
  let cardTaskId;
  // The original natural-language request creates a card; confirmation alone adds the fourth shared memory.
  {
    const { page, errors } = await open(1280, 720);
    await page.goto(base);
    await page.waitForFunction(id => document.querySelector('.sidebar .bot-item[aria-current="page"]')
      ?.getAttribute('data-bot-id') === id, main.botId);
    assert.equal(await page.locator('.bot-heading strong').innerText(), main.name);
    const sending = receipt(page, `/api/bots/${main.botId}/messages`);
    await page.locator('#chat-composer').fill(`所有助手都记住：${CARD_MEMORY}`);
    await page.keyboard.press('Enter');
    cardTaskId = (await accepted(sending, 202)).taskId;
    const card = page.locator('.proposal-card').filter({ hasText: '所有助手记住' });
    await card.waitFor();
    assert.equal(await card.count(), 1);
    await memories([MEMORY, ...IMPORTED]);
    await card.scrollIntoViewIfNeeded();
    await shot(page, 'shared-memory-card-1280.png');
    const confirming = page.waitForResponse(response => response.url().startsWith(`${base}/api/proposals/`)
      && response.url().endsWith('/confirm') && response.request().method() === 'POST');
    await card.getByRole('button', { name: '确认执行', exact: true }).click();
    const confirmed = await accepted(confirming, 200);
    assert.equal(confirmed.tool, 'remember');
    assert.equal(confirmed.taskId, cardTaskId);
    assert.equal(confirmed.status, 'confirmed');
    assert.equal(confirmed.args.scope, 'shared');
    await card.locator('.proposal-result').waitFor();
    results.cardResult = await card.locator('.proposal-result').innerText();
    results.afterCard = (await memories([MEMORY, ...IMPORTED, CARD_MEMORY])).map(memory => memory.content);
    results.errorsCard = errors;
  }
  assert.deepEqual((await get(`/api/tasks/${cardTaskId}`)).memoryContext, snapshot(beforeCard));
  // Preserve the existing single synthetic API admission, now checking its actual receipt and durable terminal task.
  const chatBefore = (await get(`/api/bots/${main.botId}/chat`)).tasks.length;
  const sentResponse = await fetch(`${base}/api/bots/${main.botId}/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(READ_MS),
    body: JSON.stringify({ content: '你好（合成验收）', requestId: `shared-memory-${Date.now()}` }),
  });
  assert.equal(sentResponse.status, 202);
  results.receipts.push({ path: `/api/bots/${main.botId}/messages`, status: 202 });
  const sent = await sentResponse.json();
  const taskId = sent.task?.taskId ?? sent.taskId;
  assert(taskId);
  const task = await until(async () => {
    const value = await get(`/api/tasks/${taskId}`);
    return ['queued', 'running'].includes(value.status) ? undefined : value;
  }, 'The original shared-memory task did not settle');
  assert.equal(task.status, 'succeeded');
  assert.equal(task.model.mode, 'simulation');
  const frozen = snapshot(await memories([MEMORY, ...IMPORTED, CARD_MEMORY]));
  assert.deepEqual(task.memoryContext, frozen);
  results.memoryContext = task.memoryContext;
  results.task = { taskId, status: task.status };
  assert.equal((await get(`/api/bots/${main.botId}/chat`)).tasks.length, chatBefore + 1);
  assert.equal((await get('/api/status')).liveRequests, initialStatus.liveRequests);
  if (results.title !== TITLE || !results.emptyText.includes('所有助手都会用到') || results.saved?.[0] !== MEMORY
    || !results.memoryContext?.some(memory => memory.shared === true && memory.content === MEMORY)
    || !results.confirmShown || results.afterOneClick !== 1 || results.errors1280.length) failures.push('flow');
  if (!results.cardResult?.includes('所有助手都会记住') || results.afterCard?.length !== 4 || results.errorsCard.length) {
    failures.push('card');
  }
  if (results.importLines?.length !== 2 || !results.importNote?.includes('1 条像密码') || !results.importNote?.includes('1 条重复')
    || !results.importFocus.startsWith('勾选要记住的') || results.afterImport?.length !== 3
    || results.afterImport.some(line => line.includes('hunter2')) || results.errorsImport.length) failures.push('import');
  assert.deepEqual(allErrors, []);
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  try {
    await browser?.close();
  } catch (error) {
    failures.push(`Cleanup: ${String(error)}`);
  }
  writeFileSync(`${out}/shared-memory-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
}
console.log(JSON.stringify({ failures, saved: results.saved, memoryContext: results.memoryContext }));
process.exitCode = failures.length ? 1 : 0;
