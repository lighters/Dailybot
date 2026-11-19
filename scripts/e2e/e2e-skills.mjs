import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use the isolated loopback Faux host');
const WAIT_MS = 30_000;
const POLL_MS = 100;
const SKILL = {
  name: '项目晨报（合成）', whenToUse: '用户要每日项目晨报或进展汇总时',
  body: '1. 列出昨天以来的变化\n2. 风险单列\n3. 待办写负责人和期限，缺的写“待核”',
};
const PLAN = '每日晨报（合成）';
const PROMPT = '合成检查：出今天的项目晨报';
const results = { errors: [], receipts: [] };
let browser;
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
function receipt(page, path, method) {
  return page.waitForResponse(response => response.url() === base + path && response.request().method() === method);
}
async function accepted(pending, status) {
  const response = await pending;
  assert.equal(response.status(), status);
  results.receipts.push({ path: new URL(response.url()).pathname, method: response.request().method(), status });
  return response.json();
}
async function page(viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const value = await context.newPage();
  value.on('pageerror', error => results.errors.push(error.message));
  await value.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return value;
}
async function shot(value, name) {
  await value.evaluate(() => document.fonts.ready);
  await value.screenshot({ path: `${out}/${name}`, animations: 'disabled' });
}
try {
  const initialStatus = await api('/api/status');
  assert.equal(initialStatus.mode, 'simulation');
  assert.deepEqual((await api('/api/skills')).skills, []);
  const beforePlans = (await api(`/api/bots/${seed.meeting}/details`)).routines.length;
  const beforeTasks = (await api(`/api/bots/${seed.meeting}/chat`)).tasks.length;
  browser = await chromium.launch();
  const d = await page({ width: 1280, height: 720 });
  await d.goto(`${base}/#settings/skills`);
  await d.getByText('还没有技能。', { exact: true }).waitFor();
  await shot(d, 'skills-empty-desktop-20261021.png');
  await d.getByRole('button', { name: '添加技能', exact: true }).click();
  await d.locator('.skill-form label:has-text("名称") input').fill(SKILL.name);
  await d.locator('.skill-form label:has-text("适用场景") input').fill(SKILL.whenToUse);
  await d.locator('.skill-form textarea').fill(SKILL.body);
  const creating = receipt(d, '/api/skills', 'POST');
  await d.locator('.skill-form').getByRole('button', { name: '保存技能', exact: true }).click();
  const created = await accepted(creating, 201);
  for (const key of Object.keys(SKILL)) assert.equal(created[key], SKILL[key]);
  assert.equal(created.revision, 1);
  assert.equal(created.status, 'active');
  assert.equal((await api('/api/skills')).skills.length, 1);
  assert.deepEqual((await api(`/api/bots/${seed.meeting}/skills`)).skillIds, [], 'Saving is separate from enabling');
  const row = d.locator('[role=dialog] .settings-row').filter({ hasText: SKILL.name });
  await row.waitFor();
  results.settingsRow = await row.innerText();
  assert(results.settingsRow.includes(SKILL.whenToUse) && results.settingsRow.includes('第 1 版'));
  await shot(d, 'skills-settings-desktop-20261021.png');
  await d.goto(base);
  await d.locator('.bot-item[aria-label^="打开 会议助手"]').click();
  await d.locator('.bot-heading').click();
  await d.locator('.panel-link').filter({ hasText: '技能' }).click();
  const toggle = d.getByRole('switch', { name: `启用技能 ${SKILL.name}`, exact: true });
  await toggle.waitFor();
  const enabling = receipt(d, `/api/bots/${seed.meeting}/skills`, 'PUT');
  await toggle.click();
  const enabled = await accepted(enabling, 200);
  assert.deepEqual(enabled.skillIds, [created.skillId]);
  assert.equal(enabled.revision, 1);
  await until(async () => await toggle.getAttribute('aria-checked') === 'true', 'The persisted skill was not shown enabled');
  const botSkills = `/api/bots/${seed.meeting}/skills`;
  const other = await fetch(base + botSkills, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ skillIds: [], expectedRevision: enabled.revision }),
  });
  assert.equal(other.status, 200);
  const stale = receipt(d, botSkills, 'PUT');
  await toggle.click();
  const conflict = await accepted(stale, 409);
  await until(async () => await toggle.getAttribute('aria-checked') === 'false', 'Reload the grants after a conflict');
  const alert = d.locator('.side-panel').getByRole('alert', { name: '' }).filter({ hasText: conflict.error });
  assert.equal(await alert.isVisible(), true, 'Keep the conflict visible after the refreshed grants arrive');
  const retry = receipt(d, botSkills, 'PUT');
  await toggle.click();
  assert.deepEqual((await accepted(retry, 200)).skillIds, [created.skillId]);
  await toggle.scrollIntoViewIfNeeded();
  await shot(d, 'skills-bot-desktop-20261021.png');
  await d.getByRole('button', { name: '返回详情', exact: true }).click();
  await d.getByRole('button', { name: '添加计划', exact: true }).click();
  await d.locator('.details-form label:has-text("名称") input').fill(PLAN);
  await d.locator('.details-form label:has-text("任务内容") textarea').fill('出今天的项目晨报');
  await d.locator('.details-form label:has-text("按技能执行") select').selectOption({ label: SKILL.name });
  await shot(d, 'skills-plan-form-desktop-20261021.png');
  const planning = receipt(d, `/api/bots/${seed.meeting}/routines`, 'POST');
  await d.locator('.details-form button.details-primary').click();
  const plan = await accepted(planning, 201);
  assert.equal(plan.botId, seed.meeting);
  assert.equal(plan.name, PLAN);
  assert.equal(plan.skillId, created.skillId);
  const plans = (await api(`/api/bots/${seed.meeting}/details`)).routines;
  assert.equal(plans.length, beforePlans + 1);
  assert.equal(plans.filter(value => value.id === plan.id && value.skillId === created.skillId).length, 1);
  const planButton = d.locator('button.panel-row-main').filter({ hasText: PLAN });
  await until(async () => (await planButton.innerText()).includes(`按技能《${SKILL.name}》执行`), 'Actual plan row lost its skill');
  results.planRow = await planButton.innerText();
  const sending = receipt(d, `/api/bots/${seed.meeting}/messages`, 'POST');
  await d.locator('#chat-composer').fill(PROMPT);
  await d.locator('.composer-bottom > button').click();
  const admitted = await accepted(sending, 202);
  let full;
  await until(async () => {
    full = await api(`/api/tasks/${admitted.taskId}`);
    return !['queued', 'running'].includes(full.status);
  }, 'The actual skill task did not reach a terminal state');
  assert.equal(full.status, 'succeeded');
  const snapshot = { skillId: created.skillId, revision: 1, ...SKILL };
  assert.deepEqual(full.skillSnapshot, [snapshot]);
  assert.equal(full.model?.mode, 'simulation');
  const chat = await api(`/api/bots/${seed.meeting}/chat`);
  assert.equal(chat.tasks.length, beforeTasks + 1);
  assert.equal(chat.tasks.filter(task => task.taskId === admitted.taskId && task.prompt === PROMPT).length, 1);
  results.frozen = full.skillSnapshot;
  results.task = { taskId: full.taskId, status: full.status };
  results.skill = { skillId: created.skillId, revision: created.revision };
  results.plan = { id: plan.id, skillId: plan.skillId, revision: plan.revision };
  const m = await page({ width: 375, height: 812 });
  await m.goto(`${base}/#settings/skills`);
  await m.locator('[role=dialog] .settings-row').filter({ hasText: SKILL.name }).waitFor();
  await shot(m, 'skills-settings-phone-20261021.png');
  results.phone = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > innerWidth) };
  assert.equal(results.phone.horizontalScroll, false);
  const skills = (await api('/api/skills')).skills;
  assert.equal(skills.length, 1);
  assert.equal(skills[0].skillId, created.skillId);
  const retainedPlans = (await api(`/api/bots/${seed.meeting}/details`)).routines;
  assert.equal(retainedPlans.length, beforePlans + 1);
  assert.equal(retainedPlans[0].id, plan.id, 'The task and reload do not create another plan');
  assert.deepEqual((await api(`/api/bots/${seed.meeting}/skills`)).skillIds, [created.skillId]);
  const revisions = (await api(`/api/skills/${created.skillId}/revisions`)).revisions;
  assert.equal(revisions.length, 1);
  assert.equal(revisions[0].revision, 1);
  assert.equal(revisions[0].body, SKILL.body);
  assert.equal((await api('/api/status')).liveRequests, initialStatus.liveRequests);
} catch (error) {
  results.errors.push(error instanceof Error ? error.message : String(error));
} finally {
  try {
    await browser?.close();
  } catch (error) {
    results.errors.push(`Cleanup: ${String(error)}`);
  }
  writeFileSync(`${out}/skills-e2e-20261021.json`, JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results));
process.exitCode = results.errors.length ? 1 : 0;
