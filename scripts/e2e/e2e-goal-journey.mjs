import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
assert(realpathSync(out).startsWith(realpathSync(tmpdir()) + sep), 'Only temporary synthetic output is allowed');
const data = mkdtempSync(join(out, 'data-'));
const port = Number(process.env.DAILYBOT_GOAL_JOURNEY_PORT ?? '4566');
const base = `http://127.0.0.1:${port}`;
const report = { synthetic: true, realProductHttp: true, localFauxProvider: 'faux-goal-journey',
  realModelRequests: 0, paidNetworkRequests: 0, checks: [], gaps: [], errors: [], receipts: [] };
const POLL_MS = 25;
const DEADLINE_MS = 20000;
const WATCHDOG_MS = 180000;
const pause = ms => new Promise(accept => setTimeout(accept, ms));
async function until(read, name) {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    if (await read()) return;
    await pause(POLL_MS);
  }
  throw new Error(`Timed out: ${name}`);
}
async function api(path, body) {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path} HTTP${response.status}`);
  return response.json();
}
let host;
let browser;
let activePage;
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (interrupted) return;
  interrupted = true;
  if (browser) void browser.close();
  host?.kill('SIGTERM');
});
const watchdog = setTimeout(() => process.emit('SIGTERM'), WATCHDOG_MS);
try {
  const bound = createServer();
  await new Promise((accept, reject) => {
    bound.once('error', reject);
    bound.listen(port, '127.0.0.1', accept);
  });
  await new Promise(accept => bound.close(accept));
  const env = { ...process.env, DAILYBOT_PORT: String(port), DAILYBOT_BIND_HOST: '127.0.0.1',
    DAILYBOT_SEARCH_PROVIDER: 'faux' };
  delete env.DAILYBOT_FREE_GATEWAY_URL;
  delete env.DAILYBOT_ENTERPRISE_GATEWAY_URL;
  const log = openSync(join(out, 'host.log'), 'w');
  host = spawn(process.execPath, ['--import', 'tsx', 'scripts/e2e/goal-journey-host.mts', data], {
    cwd: process.cwd(), env, stdio: ['ignore', log, log],
  });
  closeSync(log);
  await until(async () => {
    try { return (await fetch(base + '/api/health')).ok; }
    catch { return false; }
  }, 'owned host');
  const health = await api('/api/health');
  assert.equal(health.instance, createHash('sha256').update(realpathSync(data)).digest('hex').slice(0, 16));
  const seed = await api('/__fixture/seed');
  assert.equal(seed.localFauxProvider, report.localFauxProvider);
  report.seed = seed;
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  activePage = page;
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('response', response => {
    const request = response.request();
    if (request.method() !== 'POST' && request.method() !== 'PATCH') return;
    if (!response.url().startsWith(base + '/api/')) return;
    report.receipts.push({ path: new URL(response.url()).pathname, method: request.method(), status: response.status() });
  });
  await context.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', id);
  }, seed.botId);
  await page.goto(base);
  await page.locator('#chat-composer').waitFor();
  const goalOf = async () => (await api('/api/goals')).goals.find(goal => goal.goalId === seed.goalId);
  async function settled(taskId) {
    let task;
    await until(async () => {
      task = await api(`/api/tasks/${taskId}`);
      return !['queued', 'running'].includes(task.status);
    }, `task ${taskId}`);
    assert.equal(task.status, 'succeeded', task.error ?? 'The real task must complete');
    assert.deepEqual(task.goalAssignment, { goalId: seed.goalId, revision: seed.goalRevision });
    assert(task.modelRoute?.candidates.every(candidate => candidate.providerId === report.localFauxProvider));
    return task;
  }
  async function closePanels() {
    const document = page.getByRole('button', { name: '关闭文档', exact: true });
    if (await document.isVisible()) await document.click();
    const panel = page.getByRole('button', { name: '关闭面板', exact: true });
    if (await panel.isVisible()) await panel.click();
  }
  async function details() {
    await closePanels();
    await page.locator('.bot-heading').click();
    await page.getByRole('heading', { name: '计划', exact: true }).waitFor();
  }
  const requests = [];
  async function runPeriod() {
    await details();
    await page.locator('button.panel-row-main').filter({ hasText: seed.planName }).click();
    const response = page.waitForResponse(value => value.url() === `${base}/api/bots/${seed.botId}/routines/${seed.planId}/run`
      && value.request().method() === 'POST');
    await page.getByRole('button', { name: '现在运行一次', exact: true }).click();
    const receipt = await response;
    assert.equal(receipt.status(), 202);
    requests.push(receipt.request().postDataJSON());
    const task = await settled((await receipt.json()).taskId);
    await closePanels();
    await page.locator(`#task-message-${task.taskId}-assistant`).waitFor();
    return task;
  }
  async function saveReply(task) {
    const response = page.waitForResponse(value => value.url() === `${base}/api/tasks/${task.taskId}/deliverable`
      && value.request().method() === 'POST');
    await page.locator(`#task-message-${task.taskId}-assistant`).getByRole('button', { name: '保存为成果', exact: true }).click();
    const receipt = await response;
    assert.equal(receipt.status(), 200);
    const saved = (await receipt.json()).deliverable;
    assert.equal(saved.excluded, false);
    const document = await api(`/api/pages/${encodeURIComponent(saved.id)}`);
    assert.equal(document.content, task.response);
    assert.equal(document.deliverable.version, 1);
    return document;
  }
  async function updateNote(marker) {
    await details();
    await page.locator('.library-row').filter({ hasText: seed.noteTitle }).click();
    await page.locator('.library-row[aria-expanded="false"]').filter({ hasText: seed.noteTitle }).click();
    await page.getByRole('button', { name: `编辑 ${seed.noteTitle}`, exact: true }).click();
    await page.locator('.library-editor textarea').fill(`${marker}：合成项目资料，负责人合成同事，日期待核。`);
    const response = page.waitForResponse(value => value.url().endsWith(`/library/${seed.noteId}`)
      && value.request().method() === 'PATCH');
    await page.getByRole('button', { name: /保存修改/u }).click();
    assert.equal((await response).status(), 200);
    await closePanels();
  }
  async function openGoal() {
    await closePanels();
    if (!await page.locator('.rail-goals').isVisible()) await page.locator('.mobile-menu').click();
    await page.locator('.rail-goals').click();
    await page.locator('.side-panel .result-open').filter({ hasText: seed.goalTitle }).click();
    await page.locator('.goal-runs').waitFor();
  }
  async function collectPublished(task, title) {
    await closePanels();
    if (!await page.locator('.rail-results').isVisible()) await page.locator('.mobile-menu').click();
    await page.locator('.rail-results').click();
    await page.locator('.results-candidates > summary').click();
    const entry = page.locator('.result-entry').filter({ hasText: title });
    await entry.getByRole('button', { name: '历史与管理', exact: true }).click();
    const response = page.waitForResponse(value => value.url() === `${base}/api/tasks/${task.taskId}/deliverable`
      && value.request().method() === 'POST');
    await page.getByRole('button', { name: '保存为成果', exact: true }).click();
    assert.equal((await response).status(), 200);
    await closePanels();
  }

  const first = await runPeriod();
  const one = await saveReply(first);
  assert.match(one.content, /LIBRARY-ONE/u);
  assert.match(one.content, /SOURCE-1/u);
  report.checks.push('period1: real UI admission, actual read tools, explicit save and exact persisted body');

  await updateNote('LIBRARY-TWO');
  await api('/__fixture/source-state', { version: 2, status: 200 });
  const second = await runPeriod();
  const two = await saveReply(second);
  assert.notEqual(one.deliverable.rootId, two.deliverable.rootId);
  assert.match(two.content, /LIBRARY-TWO/u);
  assert.match(two.content, /SOURCE-2/u);
  assert.equal((await api(`/api/pages/${encodeURIComponent(one.deliverable.id)}`)).content, one.content);
  assert.equal(first.librarySnapshot[0].revision, 1);
  assert.equal(second.librarySnapshot[0].revision, 2);
  report.checks.push('period2: real Library edit and source change create a new period without mutating period1');

  await api('/__fixture/source-state', { version: 2, status: 503 });
  await page.locator(`#task-message-${second.taskId}-assistant .page-card-open`).click();
  await page.locator('.page-document').waitFor();
  const revisionPrompt = `请修改这份报告文档，重新读取 ${seed.sourceUrl}，保留来源与校验标记并发布完整修订。`;
  const revisionResponse = page.waitForResponse(value => value.url() === `${base}/api/bots/${seed.botId}/messages`
    && value.request().method() === 'POST');
  await page.locator('#chat-composer').fill(revisionPrompt);
  await page.locator('#chat-composer').press('Enter');
  const revisionReceipt = await revisionResponse;
  assert.equal(revisionReceipt.status(), 202);
  assert.deepEqual(revisionReceipt.request().postDataJSON().pageReference,
    { id: two.deliverable.id, version: two.deliverable.version });
  const blocked = await settled((await revisionReceipt.json()).taskId);
  const chat = await api(`/api/bots/${seed.botId}/chat`);
  const question = chat.questions.find(item => item.taskId === blocked.taskId);
  assert(question && question.status === 'pending');
  const failedSteps = await api(`/api/tasks/${blocked.taskId}/steps`);
  assert(failedSteps.steps.some(step => step.toolName === 'web_fetch' && step.status === 'failed'));
  const progressPending = await api(`/api/goals/${seed.goalId}/progress`);
  assert.equal(progressPending.runs.find(run => run.taskId === blocked.taskId).deliverable, undefined);
  report.checks.push('synthetic source503 passes through real web_fetch and ask_user; pending turn is not a deliverable');

  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await openGoal();
    const row = page.locator(`.goal-run[data-task-id="${blocked.taskId}"]`);
    await row.waitFor();
    const text = await row.innerText();
    const pendingExplained = /等你回答|需要你回答|503|读取失败/u.test(text);
    if (!pendingExplained) {
      const gap = { name: 'goal-pending-reason-not-visible', width, taskId: blocked.taskId,
        actualQuestionStatus: question.status, taskStatus: blocked.status, goalRow: text };
      report.gaps.push(gap);
      console.log(JSON.stringify({ gap }));
    }
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `goal-pending-${width}.png`) });
    await row.getByRole('button', { name: '查看记录', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.locator(`#task-message-${blocked.taskId}-assistant`).waitFor();
    const card = page.locator('.question-card').filter({ hasText: question.title });
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `original-question-${width}.png`) });
    assert.equal(await page.locator('.side-panel').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await api('/__fixture/source-state', { version: 3, status: 200 });
  const card = page.locator('.question-card').filter({ hasText: question.title });
  await card.getByRole('radio', { name: '来源恢复后继续改稿', exact: true }).focus();
  await page.keyboard.press('Space');
  const answerResponse = page.waitForResponse(value => value.url().endsWith(`/questions/${question.questionId}/answer`)
    && value.request().method() === 'POST');
  await card.getByRole('button', { name: '提交回答', exact: true }).click();
  const answerReceipt = await answerResponse;
  assert.equal(answerReceipt.status(), 202);
  const answer = await settled((await answerReceipt.json()).task.taskId);
  assert.deepEqual(answer.librarySnapshot, blocked.librarySnapshot);
  assert.equal(answer.userAnswers.questionId, question.questionId);
  const afterAnswer = await api(`/api/bots/${seed.botId}/chat`);
  assert.equal(afterAnswer.questions.find(item => item.questionId === question.questionId).answerTaskId, answer.taskId);
  const revision = afterAnswer.pages.find(item => item.taskId === answer.taskId);
  assert(revision?.page);
  assert.equal(revision.rootId, two.deliverable.rootId);
  assert.equal(revision.previousId, two.deliverable.id);
  assert.equal(revision.version, 2);
  const revised = await api(`/api/pages/${encodeURIComponent(revision.id)}`);
  assert.match(revised.content, /LIBRARY-TWO/u);
  assert.match(revised.content, /SOURCE-3/u);
  assert.equal((await api(`/api/pages/${encodeURIComponent(two.deliverable.id)}`)).content, two.content);
  await collectPublished(answer, revision.title);
  report.checks.push('original question UI answer keeps Goal and frozen inputs; recovery commits and collects the same period v2');

  await updateNote('LIBRARY-THREE');
  const third = await runPeriod();
  const three = await saveReply(third);
  assert.match(three.content, /LIBRARY-THREE/u);
  assert.match(three.content, /SOURCE-3/u);
  assert.equal(new Set([one.deliverable.rootId, two.deliverable.rootId, three.deliverable.rootId]).size, 3);
  report.checks.push('period3: independent new root and current Library source after the handled blockage');

  await openGoal();
  const answeredRun = page.locator(`.goal-run[data-task-id="${blocked.taskId}"]`);
  await answeredRun.getByText('文档修订 · 已完成', { exact: true }).waitFor();
  assert.equal(await answeredRun.getByText(/等你回答/u).count(), 0);
  const currentProgress = await api(`/api/goals/${seed.goalId}/progress`);
  assert.equal(currentProgress.runs.find(run => run.taskId === blocked.taskId).pendingQuestion, undefined);
  assert.deepEqual((await api(`/api/tasks/${first.taskId}`)).librarySnapshot, first.librarySnapshot);
  await page.getByRole('button', { name: '结束目标', exact: true }).click();
  const endedResponse = page.waitForResponse(value => value.url().endsWith(`/goals/${seed.goalId}/actions`)
    && value.request().method() === 'POST');
  await page.getByRole('button', { name: /确认结束/u }).click();
  assert.equal((await endedResponse).status(), 200);
  await until(async () => (await goalOf()).status === 'ended', 'ended goal persisted');
  const tick = await api('/__fixture/ended-tick', {});
  assert.equal(tick.before, tick.after);
  const replay = await api(`/api/bots/${seed.botId}/routines/${seed.planId}/run`, requests[0]);
  assert.equal(replay.taskId, first.taskId);
  const audit = await api('/__fixture/audit');
  assert.equal(audit.tasks.length, 5);
  assert.equal(audit.plan.paused, true);
  assert.equal(audit.goal.status, 'ended');
  assert.equal(audit.progress.runs.length, 5);
  assert(audit.tasks.every(task => task.goalAssignment?.goalId === seed.goalId));
  assert.equal(audit.sourceHits.filter(hit => hit.status === 503).length, 1);
  assert(audit.tasks.every(task => task.modelRoute?.candidates.every(candidate => candidate.providerId === report.localFauxProvider)));
  report.checks.push('UI end pauses the plan; controlled due tick admits nothing and an old request replays its original Task');
  report.audit = audit;
  report.metrics = await api('/api/status');
  report.periods = [one.deliverable, two.deliverable, three.deliverable];
  report.revision = revision;
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.errors.push(error instanceof Error ? error.message : String(error));
  if (activePage && !activePage.isClosed()) {
    await activePage.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  }
} finally {
  clearTimeout(watchdog);
  if (browser) await browser.close();
  if (host) {
    host.kill('SIGTERM');
    try { await until(() => host.exitCode !== null || host.signalCode !== null, 'owned host stopped'); }
    catch { host.kill('SIGKILL'); }
  }
  writeFileSync(join(out, 'goal-journey-e2e.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ out, checks: report.checks.length, gaps: report.gaps, errors: report.errors }));
process.exitCode = report.errors.length || report.gaps.length ? 1 : 0;
