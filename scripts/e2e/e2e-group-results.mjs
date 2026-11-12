import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { api, closeStage, noOverflow, openGroup, openResults, openStage, settle } from './group-page-helpers.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
mkdirSync(out, { recursive: true });
const results = { synthetic: true, provider: 'Faux', widths: {}, checks: [], failures: [] };
const browser = await chromium.launch();
try {
  const group = await api(base, '/api/groups', {
    requestId: `e2e-group-results-${Date.now()}`, name: '成果验收组', memberBotIds: [seed.meeting, seed.research],
  });
  results.groupId = group.groupId;
  const sent = await api(base, `/api/groups/${group.groupId}/messages`, {
    content: '整理本周进展', requestId: `e2e-group-results-m-${Date.now()}`, mentions: [seed.meeting],
  });
  await settle(base, sent.taskId);
  const chat = await api(base, `/api/groups/${group.groupId}/chat`);
  const member = chat.delegatedTasks.find(task => task.parentTaskId === sent.taskId && task.botId === seed.meeting);
  assert(member, 'the actual group run has the requested member task');
  const source = await api(base, `/api/tasks/${member.taskId}`);
  assert.equal(source.status, 'succeeded');
  const first = await openGroup(browser, base, group, 1280, 800, results.failures);
  const reply = first.page.locator(`#task-message-${member.taskId}-assistant`);
  const save = reply.getByRole('button', { name: '保存为成果', exact: true });
  await save.scrollIntoViewIfNeeded();
  await first.page.screenshot({ path: `${out}/group-results-before-1280.png`, animations: 'disabled' });
  const saving = first.page.waitForResponse(response => response.request().method() === 'POST'
    && response.url() === `${base}/api/tasks/${member.taskId}/deliverable`);
  await save.click();
  assert.equal((await saving).status(), 200);
  const saved = (await api(base, '/api/deliverables?selection=saved')).deliverables
    .filter(item => item.taskId === member.taskId);
  assert.equal(saved.length, 1, 'one actual saved result for this member reply');
  const document = saved[0];
  assert.equal(document.groupId, group.groupId);
  assert.equal(document.groupName, group.name);
  assert.equal(document.botId, seed.meeting);
  assert.equal(document.version, 1);
  const original = await api(base, `/api/pages/${encodeURIComponent(document.id)}`);
  assert.equal(original.content, source.response, 'saved Page is exactly the original group reply');
  assert.equal(original.simulated, true);
  results.saved = { id: document.id, groupName: document.groupName, botName: document.botName, version: document.version };
  results.checks.push('real save receipt and readback preserve member, group, version and original reply');

  for (const [width, height] of [[1280, 800], [1920, 1080], [375, 812]]) {
    const current = width === 1280 ? first : await openGroup(browser, base, group, width, height, results.failures);
    const { page, context } = current;
    const card = page.locator(`#task-message-${member.taskId}-assistant .page-card-open`);
    await card.waitFor();
    assert.equal(await page.locator(`#task-message-${member.taskId}-assistant .result-save-action`).count(), 0);
    await openStage(page, card, document, original.content);
    await noOverflow(page);
    await page.screenshot({ path: `${out}/group-results-saved-${width}.png`, animations: 'disabled' });
    await closeStage(page, card);
    const rows = await openResults(page, group.name);
    const row = rows.filter({ hasText: document.title });
    assert.equal(await row.count(), 1);
    const entry = await row.locator('.result-open').innerText();
    assert(entry.includes(document.botName) && entry.includes(`群聊《${group.name}》`));
    await page.screenshot({ path: `${out}/group-results-panel-${width}.png`, animations: 'disabled' });
    await openStage(page, row.locator('.result-open'), document, original.content);
    await noOverflow(page);
    await closeStage(page);
    results.widths[width] = { overflow: false, keyboardPage: true, groupSource: entry, version: document.version };
    if (width !== 1280) await context.close();
  }
  results.checks.push('three widths open Page from the original reply and source-labelled result row by keyboard');

  const rows = await openResults(first.page, group.name);
  await rows.filter({ hasText: document.title }).getByRole('button', { name: '历史与管理', exact: true }).click();
  await first.page.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
  assert.equal(await first.page.getByRole('button', { name: '存入资料', exact: true }).count(), 0);
  assert.equal(await first.page.getByRole('button', { name: '按此方式定时做', exact: true }).count(), 0);
  const removing = first.page.waitForResponse(response => response.request().method() === 'POST'
    && response.url() === `${base}/api/tasks/${member.taskId}/deliverable`);
  await first.page.getByRole('button', { name: '取消保存', exact: true }).click();
  assert.equal((await removing).status(), 200);
  await first.page.getByText(/已取消保存，聊天与版本仍保留/u).waitFor();
  const removed = await api(base, `/api/deliverables/${encodeURIComponent(document.id)}`);
  assert.equal(removed.deliverable.excluded, true);
  assert.deepEqual(removed.versions.map(item => item.id), original.versions.map(item => item.id));
  assert.equal(removed.response, original.content);
  const after = await api(base, `/api/groups/${group.groupId}/chat`);
  assert.equal(after.delegatedTasks.find(task => task.taskId === member.taskId).response, source.response);
  assert.equal(after.messages.find(message => message.taskId === member.taskId && message.role === 'assistant').content, source.response);
  assert.equal((await api(base, '/api/deliverables?selection=saved')).deliverables
    .filter(item => item.groupId === group.groupId).length, 0);
  await first.page.getByRole('button', { name: '关闭面板', exact: true }).click();
  await reply.locator('.message-body').waitFor();
  assert.equal((await reply.locator('.message-body').innerText()).replace(/\s+/gu, ' ').trim(),
    source.response.replace(/\s+/gu, ' ').trim(), 'the same task renders its entire original reply after removal');
  await reply.getByRole('button', { name: '保存为成果', exact: true }).waitFor();
  assert.equal(await reply.locator('.page-card').count(), 0, 'unsaved legacy reply returns to its full chat body');
  await reply.scrollIntoViewIfNeeded();
  await first.page.screenshot({ path: `${out}/group-results-removed-1280.png`, animations: 'disabled' });
  results.checks.push('cancel save through history removes collection membership while reply and version history stay unchanged');
  await first.context.close();
  assert.deepEqual(results.failures, []);
} catch (error) {
  results.failures.push(error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
  writeFileSync(`${out}/group-results-e2e.json`, JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results, null, 2));
if (results.failures.length) process.exit(1);
