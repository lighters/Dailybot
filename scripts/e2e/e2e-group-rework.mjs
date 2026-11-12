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
    requestId: `e2e-rework-${Date.now()}`, name: '改稿验收组', memberBotIds: [seed.meeting, seed.research],
  });
  results.groupId = group.groupId;
  const first = await api(base, `/api/groups/${group.groupId}/messages`, {
    content: '整理本周进展', requestId: `e2e-rework-first-${Date.now()}`, mentions: [seed.meeting],
  });
  await settle(base, first.taskId);
  const chat = await api(base, `/api/groups/${group.groupId}/chat`);
  const member = chat.delegatedTasks.find(task => task.parentTaskId === first.taskId && task.botId === seed.meeting);
  assert(member, 'the actual group round has its named author task');
  let document;
  let original;
  let editor;
  for (const [width, height] of [[1920, 1080], [375, 812], [1280, 800]]) {
    const current = await openGroup(browser, base, group, width, height, results.failures);
    const { page, context } = current;
    if (!document) {
      const saving = page.waitForResponse(response => response.request().method() === 'POST'
        && response.url() === `${base}/api/tasks/${member.taskId}/deliverable`);
      await page.locator(`#task-message-${member.taskId}-assistant`)
        .getByRole('button', { name: '保存为成果', exact: true }).click();
      const receipt = await saving;
      assert.equal(receipt.status(), 200);
      document = (await receipt.json()).deliverable;
      assert.equal(document.groupId, group.groupId);
      assert.equal(document.version, 1);
      assert.equal(document.excluded, false);
      original = await api(base, `/api/pages/${encodeURIComponent(document.id)}`);
      assert.equal(original.content, member.response, 'initial saved content is exactly the actual member reply');
      results.checks.push('initial group reply is explicitly saved by its real UI button and read back as version one');
    }
    const card = page.locator(`#task-message-${member.taskId}-assistant .page-card-open`);
    await card.waitFor();
    await openStage(page, card, document, original.content);
    await noOverflow(page);
    assert.equal(await page.locator('.revision-chip').count(), 0, 'Page editing uses the active document, not the old revision chip');
    assert.equal(await page.locator('#chat-composer').inputValue(), '');
    await page.screenshot({ path: `${out}/group-rework-stage-${width}.png`, animations: 'disabled' });
    results.widths[width] = { version: document.version, composerCount: 1, keyboardPage: true, overflow: false };
    if (width === 1280) editor = current;
    else await context.close();
  }
  const { page, context } = editor;
  const composer = page.locator('#chat-composer');
  await composer.pressSequentially(`@${member.botSnapshot.name}`);
  await page.locator(`#mention-${member.botId}`).waitFor();
  await page.locator(`#mention-${member.botId}`).click();
  const revisionMarker = 'GROUP_REWORK_RISK';
  await composer.pressSequentially(`请修改文档，补充风险清单 ${revisionMarker}`);
  const received = page.waitForResponse(response => response.url() === `${base}/api/groups/${group.groupId}/messages`
    && response.request().method() === 'POST');
  await composer.press('Enter');
  const response = await received;
  assert.equal(response.status(), 202);
  const payload = response.request().postDataJSON();
  assert.deepEqual(payload.pageReference, { id: document.id, version: document.version });
  assert.deepEqual(payload.mentions, [member.botId]);
  assert.equal(payload.revisionOf, undefined);
  const admitted = await response.json();
  const parent = await settle(base, admitted.taskId);
  assert.equal(parent.pageReference.action, 'revise');
  assert.equal(parent.pageReference.id, document.id);
  const after = await api(base, `/api/groups/${group.groupId}/chat`);
  const author = after.delegatedTasks.find(task => task.parentTaskId === parent.taskId && task.botId === member.botId);
  assert(author, 'the requested author actually receives the revision');
  const authorTask = await api(base, `/api/tasks/${author.taskId}`);
  assert.equal(authorTask.status, 'succeeded');
  assert.equal(authorTask.pageReference.action, 'revise');
  assert.equal(authorTask.pageReference.rootId, document.rootId);
  const latest = after.pages.find(item => item.rootId === document.rootId && item.taskId === author.taskId);
  assert(latest?.page, 'the real Faux author publishes an immutable Page revision');
  assert.equal(latest.version, 2);
  assert.equal(latest.previousId, document.id);
  assert.equal(latest.groupId, group.groupId);
  const updated = await api(base, `/api/pages/${encodeURIComponent(latest.id)}`);
  assert(updated.content.includes(original.content));
  assert(updated.content.includes(revisionMarker));
  assert.equal((await api(base, `/api/pages/${encodeURIComponent(document.id)}`)).content, original.content);
  assert.deepEqual(updated.versions.map(item => item.id), [document.id, latest.id]);
  await page.locator('.page-document').filter({ hasText: revisionMarker }).waitFor();
  assert.match(await page.locator('.page-document-byline').innerText(), /第 2 版/u);
  assert.equal(await page.locator('.page-stage').count(), 1, 'the admitted revision updates the already open Stage');
  await page.locator('.group-busy').waitFor({ state: 'detached' });
  assert.equal(await composer.isEnabled(), true, 'the final group response releases the original composer');
  await noOverflow(page);
  await page.screenshot({ path: `${out}/group-rework-updated-1280.png`, animations: 'disabled' });
  results.revision = { request: payload, parentTaskId: parent.taskId, childTaskId: author.taskId,
    rootId: latest.rootId, previousId: latest.previousId, version: latest.version, contentMarker: revisionMarker };
  results.checks.push('active Stage composer sends exact Page id/version to the selected author and real Faux publishes version two');
  await closeStage(page);
  const rows = await openResults(page, group.name);
  await page.locator('.results-candidates > summary').click();
  const second = rows.filter({ hasText: '第 2 版' });
  await second.getByRole('button', { name: '历史与管理', exact: true }).click();
  const versions = page.getByLabel('选择版本');
  await versions.locator('option').filter({ hasText: '第 2 版' }).waitFor({ state: 'attached' });
  assert.equal(await versions.locator('option').count(), 2);
  // Publishing a Page and explicitly collecting it are separate facts.
  const collecting = page.waitForResponse(value => value.url() === `${base}/api/tasks/${author.taskId}/deliverable`
    && value.request().method() === 'POST');
  await page.getByRole('button', { name: '保存为成果', exact: true }).click();
  assert.equal((await collecting).status(), 200);
  await page.getByRole('button', { name: '取消保存', exact: true }).waitFor();
  assert.equal((await api(base, '/api/deliverables?selection=saved')).deliverables
    .some(item => item.id === latest.id && item.version === 2 && item.groupId === group.groupId), true);
  results.checks.push('published version two is explicitly saved through the real history action before removing it');
  const removing = page.waitForResponse(value => value.url() === `${base}/api/tasks/${author.taskId}/deliverable`
    && value.request().method() === 'POST');
  await page.getByRole('button', { name: '取消保存', exact: true }).click();
  assert.equal((await removing).status(), 200);
  await page.getByText(/已取消保存，聊天与版本仍保留/u).waitFor();
  const retained = await api(base, `/api/pages/${encodeURIComponent(latest.id)}`);
  assert.equal(retained.deliverable.excluded, true);
  assert.equal(retained.content, updated.content);
  assert.deepEqual(retained.versions.map(item => item.id), [document.id, latest.id]);
  const retainedChat = await api(base, `/api/groups/${group.groupId}/chat`);
  assert.equal(retainedChat.messages.find(message => message.taskId === member.taskId && message.role === 'assistant').content,
    member.response);
  assert.equal((await api(base, '/api/deliverables?selection=saved')).deliverables
    .some(item => item.id === latest.id), false);
  await page.getByRole('button', { name: '关闭面板', exact: true }).click();
  await openStage(page, page.locator(`#task-message-${author.taskId}-assistant .page-card-open`), latest, retained.content);
  assert((await page.locator('.page-document').innerText()).includes(revisionMarker));
  await noOverflow(page);
  await page.screenshot({ path: `${out}/group-rework-uncollected-1280.png`, animations: 'disabled' });
  results.checks.push('cancel collection membership keeps the published body, original group reply and both immutable versions');
  await context.close();
  assert.deepEqual(results.failures, []);
} catch (error) {
  results.failures.push(error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
  writeFileSync(`${out}/group-rework-e2e.json`, JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results, null, 2));
if (results.failures.length) process.exit(1);
