import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use the runner-owned loopback Faux host');
mkdirSync(out, { recursive: true });
const WAIT_MS = 30_000;
const POLL_MS = 100;
const REGION = '.results-panel[aria-label="已保存成果"]';
const MARKER = 'RESULTS_REVISION_E2E';
const PROMPT = `请修改这份报告文档，把导出按钮期限改为 10 月 23 日，其余保持上一版，输出完整晨报，并附合成验收标记 ${MARKER}。`;
const VIEWPORTS = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1080 }],
  ['mobile', { width: 375, height: 812 }],
];
const report = { synthetic: true, realProductHttp: true, protocol: 'PageStage/PageCompanion/pageReference',
  assertions: [], viewports: [], writes: [], errors: [] };
const contexts = new Set();
let browser;
let activePage;
const hash = value => createHash('sha256').update(value).digest('hex');
function check(condition, message) {
  assert(condition, message);
  report.assertions.push(message);
}
async function api(path) {
  const response = await fetch(base + path);
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  return response.json();
}
async function until(read, message) {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    if (await read()) return;
    await new Promise(accept => setTimeout(accept, POLL_MS));
  }
  throw new Error(message);
}
async function settle(taskId) {
  let task;
  await until(async () => {
    task = await api(`/api/tasks/${encodeURIComponent(taskId)}`);
    return !['queued', 'running'].includes(task.status);
  }, 'The actual admitted Faux revision did not settle');
  check(task.status === 'succeeded', 'The admitted revision task actually succeeded');
  return task;
}
const listing = (selection, q = '') => api(`/api/deliverables?${new URLSearchParams({ selection, q })}`);
async function openResults(page) {
  const stageClose = page.getByRole('button', { name: '关闭文档', exact: true });
  if (await stageClose.isVisible()) await stageClose.click();
  const panelClose = page.getByRole('button', { name: '关闭面板', exact: true });
  if (await panelClose.isVisible()) await panelClose.click();
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator('.rail-results').click();
  await page.locator(REGION).waitFor();
  await page.locator('.sidebar.open').waitFor({ state: 'detached' });
}
async function counts(page, saved, candidates) {
  await until(async () => await page.locator(`${REGION} h3 span`).textContent() === String(saved)
    && await page.locator(`${REGION} .results-candidates > summary span`).textContent() === String(candidates),
  'The current saved/candidate snapshot did not reach the expected counts');
}
async function search(page, q) {
  const responses = ['saved', 'candidate'].map(selection => page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === 'GET' && url.pathname === '/api/deliverables'
      && url.searchParams.get('q') === q && url.searchParams.get('selection') === selection;
  }));
  await page.getByRole('searchbox', { name: '搜索成果', exact: true }).fill(q);
  for (const response of await Promise.all(responses)) assert.equal(response.status(), 200);
  const [saved, candidates] = await Promise.all([listing('saved', q), listing('candidate', q)]);
  await counts(page, saved.deliverables.length, candidates.deliverables.length);
  return { saved: saved.deliverables, candidates: candidates.deliverables };
}
async function openStage(page, button, document) {
  await button.focus();
  await page.keyboard.press('Enter');
  await page.locator('.page-stage-header h1').filter({ hasText: document.title }).waitFor();
  await until(async () => (await page.locator('.page-document-byline').innerText()).includes(`第 ${document.version} 版`),
    'Stage did not show the selected persistent version');
  check(await page.locator('.page-stage').count() === 1, 'Exactly one Page Stage is open');
  check(await page.locator('#chat-composer').count() === 1, 'Stage reuses the existing single composer');
  await page.locator('.page-companion').waitFor();
  check(await page.getByRole('button', { name: '关闭文档', exact: true }).evaluate(node => node === document.activeElement),
    'Opening Stage focuses its existing close control');
  check((await page.locator('.bot-heading strong').innerText()).includes('会议助手'), 'Opening the result selects its actual author');
}
async function screenshot(page, filename) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
  check(!await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), `${filename}: no horizontal overflow`);
  await page.screenshot({ path: join(out, filename), animations: 'disabled' });
}
try {
  const initialStatus = await api('/api/status');
  assert.equal(initialStatus.mode, 'simulation');
  const sourceTask = await api(`/api/tasks/${seed.tasks.work}`);
  const initialChat = await api(`/api/bots/${seed.meeting}/chat`);
  const [initialSaved, initialCandidates] = await Promise.all([listing('saved'), listing('candidate')]);
  const source = initialCandidates.deliverables.find(item => item.taskId === sourceTask.taskId);
  check(Boolean(source) && source.excluded === undefined, 'The seeded reply starts as an automatic candidate');
  check(initialSaved.deliverables.length === 0, 'Candidates do not count as saved results');
  report.source = { taskId: sourceTask.taskId, id: source.id, rootId: source.rootId, version: source.version,
    responseHash: hash(sourceTask.response) };
  let originalPage;
  let revised;
  let revisionTask;
  browser = await chromium.launch();
  for (const [name, viewport] of VIEWPORTS) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    contexts.add(context);
    const page = await context.newPage();
    activePage = page;
    page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
    page.on('request', request => {
      if (request.url().startsWith(base) && !['GET', 'HEAD'].includes(request.method()))
        report.writes.push({ method: request.method(), path: new URL(request.url()).pathname });
    });
    await page.addInitScript(id => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.selected', id);
    }, seed.main);
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    await openResults(page);
    if (name === 'desktop') {
      await counts(page, 0, initialCandidates.deliverables.length);
      await page.locator(`${REGION} .results-candidates > summary`).click();
      const candidate = page.locator(`${REGION} .results-candidates .result-entry`).filter({ hasText: source.title });
      await candidate.getByRole('button', { name: '历史与管理', exact: true }).click();
      await page.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
      const saved = page.waitForResponse(response => response.url() === `${base}/api/tasks/${source.taskId}/deliverable`
        && response.request().method() === 'POST');
      await page.getByRole('button', { name: '保存为成果', exact: true }).click();
      const receipt = await saved;
      assert.equal(receipt.status(), 200);
      assert.deepEqual(receipt.request().postDataJSON(), { saved: true });
      const persisted = (await receipt.json()).deliverable;
      check(persisted.id === source.id && persisted.excluded === false, 'The actual UI save receipt collects the source candidate');
      await page.getByRole('button', { name: '取消保存', exact: true }).waitFor();
      originalPage = await api(`/api/pages/${encodeURIComponent(source.id)}`);
      check(originalPage.content === sourceTask.response, 'The saved Page body is the exact original reply');
      await openStage(page, page.getByRole('button', { name: '打开第 1 版', exact: true }), originalPage.deliverable);
      const received = page.waitForResponse(response => response.url() === `${base}/api/bots/${seed.meeting}/messages`
        && response.request().method() === 'POST');
      await page.locator('#chat-composer').fill(PROMPT);
      check(await page.locator('#chat-composer').evaluate(node => node === document.activeElement),
        'The existing composer takes the explicit revision instruction');
      await page.locator('.composer-bottom > button').click();
      const response = await received;
      assert.equal(response.status(), 202);
      const submitted = response.request().postDataJSON();
      assert.deepEqual(submitted.pageReference, { id: source.id, version: source.version });
      check(submitted.content === PROMPT && typeof submitted.requestId === 'string',
        'UI sends the actual current instruction and request identity');
      check(submitted.revisionOf === undefined, 'Page revision uses pageReference rather than the retired revision chip');
      revisionTask = await settle((await response.json()).taskId);
      const reference = revisionTask.pageReference;
      check(reference?.action === 'revise' && reference.id === source.id && reference.taskId === sourceTask.taskId
        && reference.rootId === source.rootId && reference.version === 1 && reference.botId === seed.meeting,
      'The persistent Task freezes the selected source, root, version, author and explicit revise authority');
      check(reference.content === '' && reference.title === '',
        'HTTP retains reference identity without exposing the frozen model-only body');
      const chat = await api(`/api/bots/${seed.meeting}/chat`);
      revised = chat.pages.find(item => item.taskId === revisionTask.taskId);
      check(revised?.page && revised.rootId === source.rootId && revised.previousId === source.id && revised.version === 2,
        'The actual revision publishes same-root version two with the original predecessor');
      check(revisionTask.model?.mode === 'simulation' && revisionTask.model.providerId === 'faux' && revised.page.simulated === true,
        'The actual new Task and published Page retain Faux simulation identity');
      const detail = await api(`/api/pages/${encodeURIComponent(revised.id)}`);
      check(detail.content.startsWith(originalPage.content) && detail.content.includes(MARKER),
        'The Faux revision retains its frozen source and requested synthetic revision marker');
      await page.locator('.page-document').filter({ hasText: MARKER }).waitFor();
      await page.locator('.page-companion-user').filter({ hasText: PROMPT }).waitFor();
      check((await page.locator('.page-companion-reply').innerText()).includes(revisionTask.response),
        'PageCompanion shows the actual revision reply for this user instruction');
      check((await page.locator('.page-document-byline').innerText()).includes('第 2 版'),
        'The already open Stage displays persistent version two');
      check(await page.locator('.page-stage').count() === 1, 'The new persistent version updates the already open Stage');
      report.task = { taskId: revisionTask.taskId, status: revisionTask.status, pageReference: reference,
        model: revisionTask.model };
      report.revision = { id: revised.id, rootId: revised.rootId, version: revised.version, previousId: revised.previousId,
        contentHash: hash(detail.content), simulated: detail.simulated };
    } else {
      const [saved, candidates] = await Promise.all([listing('saved'), listing('candidate')]);
      await counts(page, saved.deliverables.length, candidates.deliverables.length);
      const original = page.locator(`${REGION} > .result-entry`).filter({ hasText: source.title });
      await openStage(page, original.getByRole('button', { name: source.title, exact: false }).first(), originalPage.deliverable);
      await page.getByRole('button', { name: '关闭文档', exact: true }).click();
      await openResults(page);
      await page.locator(`${REGION} .results-candidates > summary`).click();
      const latest = page.locator(`${REGION} .results-candidates .result-entry`).filter({ hasText: source.title });
      await openStage(page, latest.locator('.result-open'), revised);
      await page.locator('.page-document').filter({ hasText: MARKER }).waitFor();
    }
    await screenshot(page, `results-revision-${name}-20261018.png`);
    await openResults(page);
    const [saved, candidates] = await Promise.all([listing('saved'), listing('candidate')]);
    await counts(page, saved.deliverables.length, candidates.deliverables.length);
    check(saved.deliverables.length === 1 && saved.deliverables[0].id === source.id,
      `${name}: only the explicitly collected source counts as saved`);
    check(candidates.deliverables.some(item => item.id === revised.id && item.version === 2 && item.excluded === undefined),
      `${name}: publishing v2 is distinct from the user's explicit saved collection`);
    const hit = await search(page, '项目晨报');
    check(hit.saved.length === 1 && hit.candidates.length === 1, `${name}: search preserves saved/candidate separation`);
    await screenshot(page, `results-panel-${name}-20261018.png`);
    const miss = await search(page, '不存在的合成成果');
    check(miss.saved.length === 0 && miss.candidates.length === 0, `${name}: both actual filtered HTTP lists are empty`);
    check((await page.locator(REGION).innerText()).includes('没有匹配的已保存成果'), `${name}: confirmed search miss is visible`);
    report.viewports.push({ name, ...viewport, saved: saved.deliverables.length, searchHit: true, searchMiss: true });
    await context.close();
    contexts.delete(context);
    activePage = undefined;
  }
  const originalAgain = await api(`/api/pages/${encodeURIComponent(source.id)}`);
  const taskAgain = await api(`/api/tasks/${sourceTask.taskId}`);
  check(originalAgain.content === originalPage.content && taskAgain.response === sourceTask.response,
    'The old Page and original task reply remain immutable');
  assert.deepEqual(taskAgain.librarySnapshot, sourceTask.librarySnapshot);
  const finalChat = await api(`/api/bots/${seed.meeting}/chat`);
  check(finalChat.tasks.length === initialChat.tasks.length + 1,
    'One revision intent creates exactly one new Task across three read views');
  for (const role of ['user', 'assistant'])
    check(finalChat.messages.filter(message => message.taskId === revisionTask.taskId && message.role === role).length === 1,
      `The revision retains exactly one durable ${role} message`);
  assert.deepEqual(originalAgain.versions.map(item => item.id), [source.id, revised.id]);
  check(report.writes.filter(request => request.path === `/api/bots/${seed.meeting}/messages`).length === 1,
    'The browser sends the revision once');
  check(report.writes.filter(request => request.path === `/api/tasks/${sourceTask.taskId}/deliverable`).length === 1,
    'The browser explicitly saves the candidate once');
  const status = await api('/api/status');
  assert.equal(status.mode, 'simulation');
  check(status.liveRequests === initialStatus.liveRequests, 'This isolated flow adds no live-request ledger rows');
  report.metrics = {
    before: { mode: initialStatus.mode, modelRequests: initialStatus.modelRequests, liveRequests: initialStatus.liveRequests },
    after: { mode: status.mode, modelRequests: status.modelRequests, liveRequests: status.liveRequests },
    liveRequestIncrease: status.liveRequests - initialStatus.liveRequests,
  };
  check(report.viewports.length === 3 && report.errors.length === 0, 'All three viewport flows finish without browser errors');
} catch (error) {
  report.errors.push(error instanceof Error ? error.message : String(error));
  if (activePage && !activePage.isClosed())
    await activePage.screenshot({ path: join(out, 'results-failure.png') }).catch(() => {});
} finally {
  await Promise.allSettled([...contexts].map(context => context.close()));
  try {
    await browser?.close();
  } catch (error) {
    report.errors.push(`Browser cleanup: ${error instanceof Error ? error.message : String(error)}`);
  }
  writeFileSync(join(out, 'results-e2e-20261018.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ viewports: report.viewports.length, assertions: report.assertions.length, errors: report.errors }));
process.exitCode = report.errors.length ? 1 : 0;
