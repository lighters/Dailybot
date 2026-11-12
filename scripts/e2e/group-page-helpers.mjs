import assert from 'node:assert/strict';

const TASK_TIMEOUT_MS = 20_000;
const POLL_MS = 100;

export async function api(base, path, body) {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: HTTP ${response.status} ${await response.clone().text()}`);
  return response.json();
}

export async function settle(base, taskId) {
  const deadline = Date.now() + TASK_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const task = await api(base, `/api/tasks/${taskId}`);
    if (!['queued', 'running'].includes(task.status)) {
      assert.equal(task.status, 'succeeded', `actual Faux task ${taskId} must succeed`);
      return task;
    }
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`Task did not finish: ${taskId}`);
}

export async function openGroup(browser, base, group, width, height, errors) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(`${width}: ${error.message}`));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.locator('#chat-composer').waitFor();
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.getByRole('button', { name: new RegExp(`^打开群聊 ${group.name}，`, 'u') }).click();
  await page.locator('.sidebar.open').waitFor({ state: 'detached' });
  await page.locator('.group-heading').filter({ hasText: group.name }).waitFor();
  return { context, page };
}

export async function openStage(page, button, document, content) {
  await button.focus();
  await page.keyboard.press('Enter');
  await page.locator('.page-stage-header h1').filter({ hasText: document.title }).waitFor();
  assert.equal(await page.locator('.page-stage-header h1').innerText(), document.title);
  assert.equal(await page.locator('#chat-composer').count(), 1, 'Stage reuses the original composer');
  assert.equal(await page.locator('.page-stage-header button').count(), 2, 'Stage keeps only Share and close');
  assert.match(await page.locator('.page-document-byline').innerText(), new RegExp(`第 ${document.version} 版`, 'u'));
  assert.equal(await page.getByRole('button', { name: '关闭文档', exact: true })
    .evaluate(node => node === document.activeElement), true);
  const firstLine = content.split('\n').find(line => line.trim()).replace(/^#{1,6}\s+/u, '');
  assert((await page.locator('.page-document').innerText()).includes(firstLine), 'Stage renders the real persisted document');
}

export async function closeStage(page, opener) {
  await page.keyboard.press('Escape');
  await page.locator('.page-stage').waitFor({ state: 'detached' });
  if (opener) await opener.waitFor({ state: 'visible' });
  if (opener) assert.equal(await opener.evaluate(node => node === document.activeElement), true,
    'closing a Page opened from its persistent card restores that card focus');
  await page.locator('#chat-composer').waitFor();
}

export async function openResults(page, groupName) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator('.rail-results').click();
  const row = page.locator('.results-panel .result-entry').filter({ hasText: `群聊《${groupName}》` });
  await row.first().waitFor();
  return row;
}

export async function noOverflow(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false);
}
