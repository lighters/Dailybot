import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

// Real isolated HTTP/Faux host: skill save -> saved Page -> history/management -> plan draft -> goal association.
// Seed: seed.mts + seed-skill-draft.mts + seed-goals.mts. Arguments and host lifecycle are owned by pnpm e2e.
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch();
const report = { synthetic: true, results: [], failures: [] };
const TASK_WAIT_MS = 15_000;
const TASK_POLL_MS = 100;

async function request(path, body) {
  const response = await fetch(`${base}${path}`, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: HTTP ${response.status}`);
  return response.json();
}
const details = () => request(`/api/bots/${seed.botId}/details`);
const goals = async () => (await request('/api/goals')).goals;
const botSkills = () => request(`/api/bots/${seed.botId}/skills`);

async function openRail(page, selector) {
  const close = page.getByRole('button', { name: '关闭面板', exact: true });
  if (await close.isVisible()) await close.click();
  if (!await page.locator(selector).isVisible()) await page.locator('.mobile-menu').click();
  await page.locator(selector).click();
}

async function finishedTask(taskId) {
  const deadline = Date.now() + TASK_WAIT_MS;
  while (Date.now() < deadline) {
    const task = await request(`/api/tasks/${taskId}`);
    if (['succeeded', 'failed', 'cancelled'].includes(task.status)) {
      assert.equal(task.status, 'succeeded', `Faux task ended as ${task.status}`);
      return task;
    }
    await new Promise(resolve => setTimeout(resolve, TASK_POLL_MS));
  }
  throw new Error(`Faux task did not finish within ${TASK_WAIT_MS} ms`);
}

try {
  const initial = await details();
  const originalPlans = initial.routines.length;
  const originalGoals = (await goals()).length;
  const sourceEntry = initial.deliverables.find(item => item.title === '来源整理');
  assert(sourceEntry, 'seed contains the source result candidate');
  assert.equal(sourceEntry.excluded, undefined, 'the source has not been saved by the user');
  const source = await request(`/api/tasks/${sourceEntry.taskId}`);
  let savedPlan;
  let savedSkill;
  for (const width of [1280, 1920, 375]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 1920 ? 1080 : 812 }, reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    if (width === 1280) {
      const card = page.locator('.proposal-card').filter({ hasText: '技能草稿' });
      await card.getByText('保存为技能只保存做法', { exact: false }).waitFor();
      await card.getByRole('button', { name: '保存为技能', exact: true }).click();
      await card.locator('.proposal-result').waitFor();
      await page.reload();
      await page.locator('.proposal-card.status-confirmed').waitFor();
      const skills = (await request('/api/skills')).skills;
      assert.equal(skills.length, 1, 'confirming and refreshing saves one skill');
      savedSkill = skills[0];
    }
    assert.deepEqual((await botSkills()).skillIds, [], 'saving a skill does not enable it for this assistant');
    if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
    await page.locator('.bot-item').filter({ hasText: '研究助手' }).click();
    await page.locator('.bot-heading').click();
    await page.locator('.panel-link').filter({ hasText: '技能' }).click();
    await page.getByText('启用只让这个助手可用', { exact: false }).waitFor();
    const skillSwitch = page.getByRole('switch', { name: '启用技能 项目晨报（合成）', exact: true });
    assert.equal(await skillSwitch.getAttribute('aria-checked'), 'false');
    assert.match(await page.locator('.side-panel').innerText(), /第 1 版/u);
    await page.screenshot({ path: `${out}/chain-skills-${width}.png`, animations: 'disabled' });
    await page.getByRole('button', { name: '关闭面板', exact: true }).click();

    const result = page.locator(`#task-message-${source.taskId}-assistant`);
    await result.waitFor();
    if (width === 1280) {
      const saving = page.waitForResponse(response => response.url().endsWith(`/tasks/${source.taskId}/deliverable`)
        && response.request().method() === 'POST');
      await result.getByRole('button', { name: '保存为成果', exact: true }).click();
      assert.equal((await saving).status(), 200);
    }
    await result.locator('.page-card').waitFor();
    const savedPage = await request(`/api/pages/${encodeURIComponent(sourceEntry.id)}`);
    assert.equal(savedPage.deliverable.excluded, false);
    assert.equal(savedPage.deliverable.taskId, source.taskId);
    assert.equal(savedPage.content, source.response);
    assert.equal((await details()).routines.length, originalPlans + (savedPlan ? 1 : 0));
    assert.equal((await goals()).length, originalGoals, 'saving a Page cannot create a goal');
    await result.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${out}/chain-result-${width}.png`, animations: 'disabled' });
    await result.getByRole('button', { name: `打开${sourceEntry.title}`, exact: true }).click();
    await page.locator('.page-document').waitFor();
    assert.match(await page.locator('.page-document').innerText(), /来源 A：合成/u);
    await page.getByRole('button', { name: '关闭文档', exact: true }).click();

    // The confirmed Page interaction moved plan actions to the existing results history subpage.
    await openRail(page, '.rail-results');
    const entry = page.locator('.results-panel .result-entry').filter({ hasText: sourceEntry.title });
    await entry.getByRole('button', { name: '历史与管理', exact: true }).click();
    await page.getByRole('heading', { name: '历史与管理', exact: true }).waitFor();
    const schedule = page.getByRole('button', { name: '按此方式定时做', exact: true });
    assert.match(await schedule.getAttribute('title'), /只打开计划草稿，保存后才执行/u);
    await schedule.click();
    await page.locator('.routine-source-choice').waitFor();
    assert.match(await page.locator('.routine-source-choice').innerText(), /固定当时的/u);
    assert.equal(await page.getByRole('radio', { name: /固定当时的/u }).isChecked(), true);
    await page.getByLabel('按技能执行（可选）').selectOption(savedSkill.skillId);
    assert.equal((await details()).routines.length, originalPlans + (savedPlan ? 1 : 0), 'a draft is not a saved plan');
    await page.locator('.routine-source-choice').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${out}/chain-draft-${width}.png`, animations: 'disabled' });
    if (width === 1280) {
      const creating = page.waitForResponse(response => response.url().endsWith(`/bots/${seed.botId}/routines`)
        && response.request().method() === 'POST');
      await page.locator('.routine-form-actions').getByRole('button', { name: '添加计划', exact: true }).click();
      const receipt = await creating;
      assert.equal(receipt.status(), 201);
      savedPlan = await receipt.json();
      assert.equal(savedPlan.skillId, savedSkill.skillId);
      assert.deepEqual(savedPlan.source, { taskId: source.taskId, title: sourceEntry.title, materials: 'snapshot' });
    } else {
      await page.locator('.routine-form-actions').getByRole('button', { name: '取消', exact: true }).click();
    }
    await page.reload();
    await page.locator('#chat-composer').waitFor();
    const plans = (await details()).routines;
    assert.equal(plans.length, originalPlans + 1, 'saving once, cancelling and refreshing never create another plan');
    assert.deepEqual(plans.find(plan => plan.id === savedPlan.id).source, savedPlan.source);
    assert.equal(plans.find(plan => plan.id === savedPlan.id).skillId, savedSkill.skillId);
    assert.deepEqual((await botSkills()).skillIds, [], 'a plan-specific skill does not enable it for all chat tasks');

    await openRail(page, '.rail-goals');
    await page.getByText('目标记录持续跟进的约定', { exact: false }).waitFor();
    await page.locator('.side-panel .result-open').filter({ hasText: '跟进 AI 编程助手的进展' }).click();
    await page.getByRole('button', { name: '为此目标添加计划' }).waitFor();
    await page.getByText('开关只关联已有计划，不会扩大权限', { exact: false }).waitFor();
    const linked = page.locator('.goal-plan').filter({ hasText: sourceEntry.title }).getByRole('switch');
    if (width === 1280) {
      assert.equal(await linked.getAttribute('aria-checked'), 'false', 'a plan created without a goal stays unlinked');
      await linked.click();
    }
    await page.waitForFunction(name => [...document.querySelectorAll('.goal-plan')].some(row =>
      row.textContent.includes(name) && row.querySelector('[role=switch]')?.getAttribute('aria-checked') === 'true'), sourceEntry.title);
    assert.deepEqual((await goals()).find(goal => goal.goalId === seed.goalId).routineIds, [savedPlan.id]);
    assert.equal((await goals()).length, originalGoals);
    await linked.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${out}/chain-goal-${width}.png`, animations: 'disabled' });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert(overflow <= 0, `overflow at ${width}: ${overflow}`);
    assert.deepEqual(errors, []);
    report.results.push({ width, overflow, errors, savedPage: sourceEntry.id, planId: savedPlan.id, draftCreatedNoPlan: true });
    await context.close();
  }

  const run = await request(`/api/bots/${seed.botId}/routines/${savedPlan.id}/run`, { requestId: 'chain-frozen-run' });
  const frozen = await request(`/api/tasks/${run.taskId}`);
  const skill = frozen.skillSnapshot.find(item => item.skillId === savedSkill.skillId);
  assert.equal(skill.revision, savedSkill.revision);
  assert.equal(skill.body, savedSkill.body);
  assert.deepEqual(frozen.sourceContext, {
    taskId: source.taskId, prompt: source.prompt, response: source.response, createdAt: source.createdAt, materials: 'snapshot',
  });
  assert.deepEqual(frozen.librarySnapshot ?? [], source.librarySnapshot ?? []);
  const finished = await finishedTask(run.taskId);
  assert.equal(finished.modelRoute?.candidates.length ?? 0, 0);
  assert.notEqual(finished.model?.mode, 'chatgpt');
  const replay = await request(`/api/bots/${seed.botId}/routines/${savedPlan.id}/run`, { requestId: 'chain-frozen-run' });
  assert.equal(replay.taskId, run.taskId);
  const runs = (await request(`/api/bots/${seed.botId}/chat`)).tasks.filter(task => task.routineExecution?.routineId === savedPlan.id);
  assert.equal(runs.length, 1, 'the same manual request admits one task');
  assert.deepEqual((await botSkills()).skillIds, []);
  report.results.push({
    taskId: run.taskId, status: finished.status, sourceTaskId: source.taskId, skillId: skill.skillId,
    skillRevision: skill.revision, sourceSnapshotNotes: frozen.librarySnapshot?.length ?? 0,
  });
} catch (error) {
  report.failures.push(error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  await browser.close();
  writeFileSync(`${out}/persistent-chain-e2e.json`, `${JSON.stringify(report, null, 2)}\n`);
}
console.log(JSON.stringify(report));
if (report.failures.length) process.exit(1);
