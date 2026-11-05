import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const timeout = 30000;
await mkdir(out, { recursive: true });
const evidence = { provider: 'Faux', assertions: [], screenshots: [], downloads: [], errors: [] };
const check = (condition, message) => {
  assert(condition, message);
  evidence.assertions.push(message);
};
async function api(path, body) {
  const response = await fetch(base + path, body ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  } : undefined);
  assert(response.ok, `${path}: HTTP ${response.status} ${await response.clone().text()}`);
  return response.json();
}
async function settle(taskId) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const task = await api(`/api/tasks/${taskId}`);
    if (!['queued', 'running'].includes(task.status)) {
      check(task.status === 'succeeded', `${taskId}: actual Faux task succeeded`);
      return task;
    }
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error(`Task did not settle: ${taskId}`);
}
const chatPath = group => group ? `/api/groups/${seed.groupId}/chat` : `/api/bots/${seed.main}/chat`;
async function latest(root, group = false) {
  const chat = await api(chatPath(group));
  const pages = chat.pages.filter(page => page.rootId === root).sort((a, b) => b.version - a.version);
  assert(pages.length, `Missing actual chat Page root ${root}`);
  return pages[0];
}
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
async function context(width, colorScheme = 'light') {
  const ctx = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : 1000 }, colorScheme, deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  page.on('pageerror', error => evidence.errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.locator('#chat-composer').waitFor();
  return { ctx, page };
}
async function select(page, target) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  const selector = target === 'group'
    ? `.group-item[aria-label^="打开群聊 ${seed.groupName}"]` : `.bot-item[data-bot-id="${target}"]`;
  await page.locator(selector).click();
  await page.locator('.sidebar.open').waitFor({ state: 'detached' });
}
async function open(page, document) {
  await page.getByRole('button', { name: `打开${document.title}`, exact: true }).last().click();
  await page.locator('.page-stage-header h1').filter({ hasText: document.title }).waitFor();
  check(await page.locator('#chat-composer').count() === 1, 'Stage uses exactly one existing composer');
  check(await page.locator('.page-stage-header button').count() === 2, 'Stage header only has Share and close');
  check(await page.locator('.page-stage-header h1').innerText() === document.title, 'Stage header title is exact');
}
async function send(page, content, group = false, expectedStatus = 202) {
  const path = group ? `/api/groups/${seed.groupId}/messages` : `/api/bots/${seed.main}/messages`;
  const received = page.waitForResponse(response => response.url() === base + path && response.request().method() === 'POST');
  const composer = page.locator('#chat-composer');
  await composer.fill('');
  let remainder = content;
  if (group) {
    for (const name of [seed.reviewerName, seed.researchName]) {
      const prefix = `@${name} `;
      if (!remainder.startsWith(prefix)) continue;
      await composer.pressSequentially(`@${name}`);
      await page.locator('.mention-picker').waitFor();
      await page.locator('.mention-picker [role="option"]').filter({ hasText: name }).click();
      remainder = remainder.slice(prefix.length);
    }
    await composer.pressSequentially(remainder);
  } else await composer.fill(content);
  await page.locator('.composer-bottom > button').click();
  const response = await received;
  const body = await response.json();
  check(response.status() === expectedStatus, `${content}: HTTP ${expectedStatus}, got ${response.status()} ${JSON.stringify(body)}`);
  const request = response.request().postDataJSON();
  if (expectedStatus !== 202) return { body, request };
  const task = await settle(body.taskId);
  await page.waitForFunction(() => document.querySelector('#chat-composer')?.value === '');
  return { task, request };
}
async function noOverflow(page, label) {
  const dimensions = await page.evaluate(() => ({
    width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
  }));
  check(dimensions.scroll <= dimensions.width + 1, `${label}: no horizontal page overflow ${JSON.stringify(dimensions)}`);
  check(!await page.evaluate(() => window.__PAGE_EXECUTED__), `${label}: untrusted HTML did not execute`);
}
async function download(page, document, format) {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: format === 'md' ? '下载 Markdown' : '下载 HTML' }).click();
  const artifact = await pending;
  const path = resolve(out, `${document.id.replaceAll(':', '-')}.${format}`);
  await artifact.saveAs(path);
  const bytes = await readFile(path, 'utf8');
  const actual = await api(`/api/pages/${encodeURIComponent(document.id)}`);
  const endpoint = `${base}/api/pages/${encodeURIComponent(document.id)}/download?format=${format}`;
  const expected = await fetch(endpoint);
  check(expected.ok && bytes === await expected.text(), `${format}: actual browser download matches selected persistent version`);
  check(bytes.includes('模拟'), `${format}: real downloaded bytes disclose simulation`);
  check(bytes.includes(document.title), `${format}: downloaded title matches selected version`);
  if (format === 'md') check(bytes.includes(actual.content), 'Markdown download contains exact persistent version body');
  else {
    const htmlPage = await page.context().newPage();
    try {
      await htmlPage.goto(pathToFileURL(path).href);
      check((await htmlPage.locator('body').innerText()).includes('PAGE_'), 'HTML actual download retains document content');
      check(!await htmlPage.evaluate(() => window.__PAGE_EXECUTED__), 'Downloaded HTML does not execute model HTML');
      check(await htmlPage.locator('script, [onerror], a[href^="javascript:"]').count() === 0,
        'Downloaded HTML has no executable payload');
    } finally { await htmlPage.close(); }
  }
  evidence.downloads.push({ id: document.id, version: document.version, format, path, bytes: Buffer.byteLength(bytes) });
}
try {
  const { ctx, page } = await context(1280);
  try {
    await select(page, seed.main);
    await open(page, seed.pages.first);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page.keyboard.press('Escape');
    check(await page.locator('.page-share-menu').count() === 0, 'First Escape closes Share menu');
    check(await page.locator('.page-stage').count() === 1, 'First Escape keeps Stage open');
    await page.keyboard.press('Escape');
    await page.locator('.page-stage').waitFor({ state: 'detached' });
    check(await page.locator('.page-card-open:focus, #chat-composer:focus').count() === 1,
      'Closing Stage restores focus to opener or shared composer');
    await open(page, seed.pages.first);
    const revised = await send(page, '请修改文档，补充风险清单 PAGE_ALPHA_REVISION，不要改变其他内容');
    check(revised.task.pageReference?.action === 'revise', 'Explicit edit freezes revise authority');
    check(revised.request.pageReference.id === seed.pages.first.id, 'UI sends selected Page identity');
    const alpha = await latest(seed.pages.first.rootId);
    check(alpha.version === 2, 'Explicit edit creates exactly version two');
    const originalDetail = await api(`/api/pages/${encodeURIComponent(seed.pages.first.id)}`);
    check(originalDetail.content === seed.pages.first.page.content, 'Original Page body stays immutable');
    const alphaDetail = await api(`/api/pages/${encodeURIComponent(alpha.id)}`);
    check(alphaDetail.content.includes('PAGE_ALPHA_REVISION'), 'Actual revised body includes requested change');
    check(!alphaDetail.content.includes('PAGE_BETA'), 'First document does not contain second document');
    await page.locator('.page-stage .page-document').filter({ hasText: 'PAGE_ALPHA_REVISION' }).waitFor();
    check(await page.locator('.page-stage').count() === 1, 'Revision updates the already open Stage without reopening');
    await page.locator('.page-companion').waitFor();
    await page.getByRole('button', { name: '关闭文档' }).click();
    await page.locator('.page-card-updated').filter({ hasText: '下方已更新' }).waitFor();
    await open(page, alpha);
    const reader = await send(page, '请解释这份文档的第一段，不要修改文档');
    check(reader.task.pageReference?.action === 'read', 'Ordinary question freezes read authority');
    check((await latest(alpha.rootId)).version === 2, 'Read question does not publish another version');
    await download(page, alpha, 'md');
    await download(page, alpha, 'html');
    await page.getByRole('button', { name: '关闭文档' }).click();
    const closed = await send(page, '解释关闭后的引用状态');
    check(!closed.task.pageReference, 'Closing Stage clears next message Page reference');
    await open(page, seed.pages.second);
    const betaRead = await send(page, '请解释这份文档的第一段，不要修改文档');
    check(betaRead.task.pageReference.id === seed.pages.second.id, 'Second document freezes its own identity');
    check(betaRead.task.pageReference.content === '', 'HTTP task projection omits frozen document body');
    const betaDetail = await api(`/api/pages/${encodeURIComponent(seed.pages.second.id)}`);
    check(!betaDetail.content.includes('PAGE_ALPHA'), 'Two documents do not share document content');
    await select(page, seed.research);
    check(await page.locator('.page-stage').count() === 0, 'Switching conversation closes Stage');
    await select(page, seed.main);
    const switched = await send(page, '解释切换会话后的引用状态');
    check(!switched.task.pageReference, 'Switching conversation clears the old reference');

    await open(page, seed.pages.failed);
    check((await page.locator('.page-document').innerText()).includes('PAGE_FAILED_REPLY'), 'Failed reply Page remains readable');
    await page.locator('.page-companion').waitFor();
    check((await page.locator('.page-companion').innerText()).includes('可以继续提问或修改'),
      'First document opening explains the active reference before any user turn');
    const section = page.locator('.page-side-contents a').filter({ hasText: '合成章节 12' });
    await section.click();
    check(await page.locator('.page-document-scroll').evaluate(node => node.scrollTop) > 0,
      'Actual document outline scrolls its own reading surface');
    check(await page.evaluate(() => document.activeElement?.textContent === '合成章节 12'),
      'Outline navigation gives keyboard focus to the corresponding document heading');
    check(!page.url().includes('#'), 'Outline navigation does not replace product navigation hash');
    await noOverflow(page, 'failed reply and hostile markdown');
    await download(page, seed.pages.failed, 'md');
    await download(page, seed.pages.failed, 'html');
    await page.getByRole('button', { name: '关闭文档' }).click();
    check((await page.locator('.messages').innerText()).includes('文档已保存 · 回复失败'), 'Failure is separate from Page save');

    await select(page, 'group');
    await open(page, seed.pages.group);
    const before = (await api(chatPath(true))).tasks.length;
    const refusal = await send(page, '请修改文档，补充群聊风险清单', true, 409);
    check(JSON.stringify(refusal.body).includes('@'), 'Missing author mention is explicitly refused');
    check((await api(chatPath(true))).tasks.length === before, 'Refused group edit admits no task');
    const ordered = await send(page,
      `@${seed.reviewerName} @${seed.researchName} 请修改文档，补充群聊风险清单 PAGE_GROUP_REVISION`, true);
    check(JSON.stringify(ordered.task.groupMentions) === JSON.stringify([seed.reviewer, seed.research]),
      'Author mention preserves explicit reviewer -> author order');
    const groupChat = await api(chatPath(true));
    const children = groupChat.delegatedTasks.filter(task => task.parentTaskId === ordered.task.taskId);
    check(children.length === 2 && children[0].botId === seed.reviewer && children[1].botId === seed.research,
      'Actual delegated tasks execute in explicit mention order');
    const groupLatest = await latest(seed.pages.group.rootId, true);
    check(groupLatest.version === 2, 'Author publishes group document version two');
    const groupDetail = await api(`/api/pages/${encodeURIComponent(groupLatest.id)}`);
    check(groupDetail.content.includes('PAGE_GROUP_REVISION'), 'Group revision contains actual requested text');
    await page.locator('.page-stage .page-document').filter({ hasText: 'PAGE_GROUP_REVISION' }).waitFor();
    check(await page.locator('.page-stage').count() === 1, 'Group revision updates the open Stage');
    await page.getByRole('button', { name: '关闭文档' }).click();
    await open(page, groupLatest);
    const groupReader = await send(page, '请解释这份文档的第一段，不要修改文档', true);
    check(groupReader.task.pageReference.action === 'read', 'Group read needs no author mention');
    check((await latest(groupLatest.rootId, true)).version === 2, 'Group read publishes no revision');
    await download(page, groupLatest, 'md');
    await download(page, groupLatest, 'html');
  } finally { await ctx.close(); }

  // All six real-product viewports are captured for Lead's mandatory visual inspection, not claimed as viewed here.
  for (const width of [1280, 1920, 375]) {
    for (const color of ['light', 'dark']) {
      const { ctx, page } = await context(width, color);
      try {
        await select(page, seed.main);
        await page.locator('.page-card-open').last().waitFor();
        await page.getByRole('button', { name: `打开${seed.pages.failed.title}`, exact: true }).scrollIntoViewIfNeeded();
        const scroll = await page.locator('.messages').evaluate(node => node.scrollTop);
        await open(page, seed.pages.failed);
        await page.locator('.page-document-scroll').evaluate(node => { node.scrollTop = 700; });
        await noOverflow(page, `${width}/${color}/single`);
        const single = resolve(out, `pages-single-${width}-${color}.png`);
        await page.screenshot({ path: single });
        evidence.screenshots.push(single);
        await page.getByRole('button', { name: '关闭文档' }).click();
        const after = await page.locator('.messages').evaluate(node => node.scrollTop);
        check(Math.abs(after - scroll) <= 2, `${width}/${color}: Stage close restores chat scroll`);
        await select(page, 'group');
        await open(page, await latest(seed.pages.group.rootId, true));
        await noOverflow(page, `${width}/${color}/group`);
        const group = resolve(out, `pages-group-${width}-${color}.png`);
        await page.screenshot({ path: group });
        evidence.screenshots.push(group);
      } finally { await ctx.close(); }
    }
  }
  const regression = await context(1280);
  try {
    const { page } = regression;
    await select(page, seed.main);
    const created = await send(page, '把四个项目的进展汇总成一页报告。先讲结论，再列行动项，没确认的地方保留待核。');
    const createdChat = await api(chatPath(false));
    const document = createdChat.pages.find(item => item.taskId === created.task.taskId);
    check(Boolean(document?.page), 'Prototype natural creation produces a Page');
    await open(page, document);
    const revised = await send(page, '隐藏风险章节');
    check(revised.task.pageReference.action === 'revise', 'Natural hide instruction grants revision authority');
    const current = await latest(document.rootId);
    check(current.version === 2, 'Natural revision publishes exactly one new version');
    await page.getByRole('button', { name: '关闭文档' }).click();
    await api(`/api/tasks/${current.taskId}/deliverable`, { saved: false });
    await page.reload();
    await page.locator('#chat-composer').waitFor();
    await open(page, current);
    check((await api(`/api/deliverables/${encodeURIComponent(current.id)}`)).deliverable.excluded === true,
      'Excluded Page remains readable in refreshed chat and historical management');
    const reader = await send(page, '解释这份文档');
    await page.getByRole('button', { name: '关闭文档' }).click();
    const chat = await api(chatPath(false));
    const source = chat.messages.find(item => item.role === 'user' && item.taskId === current.taskId);
    await api(`/api/bots/${seed.main}/messages/${source.id}/recall`, {});
    const response = await fetch(`${base}/api/pages/${encodeURIComponent(current.id)}`);
    check(response.status === 404, 'Recalled Page cannot be read directly');
    const after = await api(`/api/tasks/${reader.task.taskId}`);
    check(after.pageReference.content === '', 'Reader HTTP projection retains no recalled body');
    await page.reload();
    await page.locator('#chat-composer').waitFor();
    check(!(await api(chatPath(false))).pages.some(item => item.id === current.id), 'Recalled Page leaves chat listing');
  } finally { await regression.ctx.close(); }
  check(evidence.errors.length === 0, 'No browser page errors');
} catch (error) {
  evidence.failure = error.stack ?? String(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await writeFile(resolve(out, 'pages-e2e.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
}
