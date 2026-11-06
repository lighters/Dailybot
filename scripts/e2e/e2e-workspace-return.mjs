import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { fixture: 'Real persisted pending cards; synthetic unread/inbox API projection with delayed delivery' };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await page.route('**/api/events*', route => route.abort());
  let latestTaskId = seed.cardTaskId;
  let seen = false;
  let cleared = false;
  let unread = true;
  let releaseInbox;
  let inboxGate = new Promise(resolve => { releaseInbox = resolve; });
  await page.route('**/api/bots', async route => {
    const response = await route.fetch();
    const body = await response.json();
    const main = body.bots.find(bot => bot.isMain).botId;
    body.unseen = { [main]: seen ? 0 : 2 };
    if (seen) cleared = true;
    await route.fulfill({ response, json: body });
  });
  await page.route('**/notifications/seen', async route => {
    seen = true;
    await route.continue();
  });
  await page.route('**/api/inbox', async route => {
    await inboxGate;
    await route.fulfill({ json: { items: [{ botId: (await page.request.get(`${base}/api/bots`).then(r => r.json()))
      .bots.find(bot => bot.isMain).botId, taskId: seed.cardTaskId, unread: false },
      { botId: (await page.request.get(`${base}/api/bots`).then(r => r.json())).bots.find(bot => bot.isMain).botId,
        taskId: latestTaskId, unread }] } });
  });
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.locator('#chat-composer').waitFor();
  assert.equal(seen, false, 'capture unread snapshot before clearing notifications');
  const updates = page.locator('.conversation-updates');
  await updates.getByRole('button', { name: '收起', exact: true }).click();
  await updates.getByRole('button', { name: '展开', exact: true }).focus();
  releaseInbox();
  await page.waitForResponse(response => response.url().endsWith('/api/inbox'));
  await page.waitForResponse(response => response.url().endsWith('/api/bots') && cleared);
  assert.equal(await updates.getByRole('button', { name: '展开', exact: true }).count(), 1, 'summary refresh preserves collapse');
  assert.equal(await updates.getByRole('button', { name: '展开', exact: true }).evaluate(n => document.activeElement === n), true);
  await updates.getByRole('button', { name: '展开', exact: true }).click();
  await updates.getByRole('button', { name: '2 份计划结果 · 查看最新' }).waitFor({ timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('.conversation-updates button') !== null);
  assert.ok(cleared, 'read count clears after inbox capture');
  assert.equal(await updates.getByRole('button', { name: '1 件等你决定' }).count(), 1);
  assert.equal(await updates.getByRole('button').count(), 3, 'only collapse and two links; no duplicate decision controls');
  await updates.getByRole('button', { name: '收起', exact: true }).click();
  assert.equal(await updates.getByRole('button', { name: '1 件等你决定' }).count(), 0);
  await updates.getByRole('button', { name: '展开', exact: true }).focus();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await updates.getByRole('button', { name: '展开', exact: true }).evaluate(n => document.activeElement === n), true);
  await updates.getByRole('button', { name: '展开', exact: true }).click();
  await updates.getByRole('button', { name: '1 件等你决定' }).click();
  await page.locator(`#task-message-${seed.cardTaskId}-assistant`).waitFor();
  await page.screenshot({ path: join(out, 'workspace-return.png') });
  const bots = await page.request.get(`${base}/api/bots`).then(r => r.json());
  const main = bots.bots.find(bot => bot.isMain);
  const other = bots.bots.find(bot => !bot.isMain);
  await page.locator(`[data-bot-id="${other.botId}"]`).click();
  await page.locator(`[data-bot-id="${main.botId}"]`).click();
  await page.locator('#chat-composer').waitFor();
  assert.equal(await updates.getByRole('button', { name: '2 份计划结果 · 查看最新' }).count(), 0,
    'a read visit cannot keep announcing the previous visit as new progress');
  const chat = await page.request.get(`${base}/api/bots/${main.botId}/chat`).then(r => r.json());
  const failed = chat.tasks.find(task => task.status === 'failed' && !task.response);
  assert.ok(failed, 'persisted seed includes a failure without an assistant reply');
  latestTaskId = failed.taskId;
  seen = false;
  cleared = false;
  await page.locator(`[data-bot-id="${other.botId}"]`).click();
  await page.locator(`[data-bot-id="${main.botId}"]`).click();
  await updates.getByRole('button', { name: '2 份计划结果 · 查看最新' }).waitFor({ timeout: 20000 });
  await updates.getByRole('button', { name: '2 份计划结果 · 查看最新' }).click();
  await page.waitForFunction(id => document.activeElement?.id === `task-message-${id}-user`, failed.taskId);
  assert.equal(await page.getByText('在聊天里没有找到这条回复，它可能已经撤回。', { exact: true }).count(), 0);
  await page.screenshot({ path: join(out, 'workspace-return-failed.png') });
  await page.waitForFunction(id => !document.querySelector(`[data-bot-id="${id}"]`)
    ?.getAttribute('aria-label')?.includes('未查看'), main.botId);
  // A new result arrives in the SAME chat while the previous captured summary is still visible.
  inboxGate = new Promise(resolve => { releaseInbox = resolve; });
  seen = false;
  cleared = false;
  unread = false;
  const nextLookup = page.waitForRequest(request => request.url().endsWith('/api/inbox'));
  const refreshed = page.waitForResponse(async response => {
    if (!response.url().endsWith('/api/bots')) return false;
    return Object.values((await response.json()).unseen ?? {}).includes(2);
  });
  await refreshed;
  await nextLookup;
  await page.locator('#chat-composer').click();
  assert.equal(seen, false, 'previous snapshot cannot clear a newly arriving unread batch');
  releaseInbox();
  await updates.getByRole('status').filter({ hasText: '摘要暂时无法读取' }).waitFor();
  assert.equal(await updates.getByRole('button', { name: /份计划结果/ }).count(), 0,
    'a read-only inbox must never fall back to an old read task');
  report.passed = true;
} finally {
  writeFileSync(join(out, 'workspace-return.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
