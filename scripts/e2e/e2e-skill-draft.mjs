import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use the isolated loopback Faux host');
const PROJECT = {
  name: '项目晨报（合成）', whenToUse: '用户要每日项目晨报或进展汇总时',
  body: '1. 列出昨天以来的变化\n2. 风险单列\n3. 待办写负责人和期限，缺的写“待核”',
};
const WEEKLY = { name: '周报（合成）', whenToUse: '用户要每周进展周报时', body: '1. 汇总本周变化\n2. 列下周计划' };
const results = { errors: [], receipts: [] };
let browser;
async function api(path) {
  const response = await fetch(base + path);
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  return response.json();
}
function receipt(page, path) {
  return page.waitForResponse(response => response.url() === base + path && response.request().method() === 'POST');
}
async function accepted(pending, status) {
  const response = await pending;
  assert.equal(response.status(), status);
  results.receipts.push({ path: new URL(response.url()).pathname, status });
  return response.json();
}
async function shot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${out}/${name}`, animations: 'disabled' });
}
function exactSkill(skill, expected) {
  assert(skill, `${expected.name}: expected one saved skill`);
  for (const key of Object.keys(expected)) assert.equal(skill[key], expected[key]);
  assert.equal(skill.revision, 1);
  assert.equal(skill.status, 'active');
}
try {
  const initialStatus = await api('/api/status');
  assert.equal(initialStatus.mode, 'simulation');
  results.before = (await api('/api/skills')).skills.length;
  assert.equal(results.before, 0, 'A pending skill proposal is not already a saved skill');
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const d = await context.newPage();
  d.on('pageerror', error => results.errors.push(error.message));
  await d.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await d.goto(base);
  const card = d.locator('.proposal-card').filter({ hasText: '技能草稿' });
  await card.waitFor();
  assert.equal(await card.count(), 1);
  assert((await card.innerText()).includes(PROJECT.whenToUse));
  assert((await card.locator('.proposal-preview').textContent()).includes(PROJECT.body));
  await card.scrollIntoViewIfNeeded();
  await shot(d, 'skill-draft-pending-desktop-20261021.png');
  const confirming = receipt(d, `/api/proposals/${seed.proposalId}/confirm`);
  await card.getByRole('button', { name: '保存为技能', exact: true }).click();
  const confirmed = await accepted(confirming, 200);
  assert.equal(confirmed.proposalId, seed.proposalId);
  assert.equal(confirmed.tool, 'create_skill');
  assert.equal(confirmed.status, 'confirmed');
  await card.locator('.proposal-result').waitFor();
  results.result = await card.locator('.proposal-result').innerText();
  let skills = (await api('/api/skills')).skills;
  assert.equal(skills.length, 1);
  exactSkill(skills[0], PROJECT);
  const projectId = skills[0].skillId;
  results.after = skills.map(skill => skill.name);
  const file = `${out}/weekly-SKILL.md`;
  writeFileSync(file, '---\nname: 周报（合成）\ndescription: 用户要每周进展周报时\n---\n\n1. 汇总本周变化\n2. 列下周计划\n');
  await d.goto(`${base}/#settings/skills`);
  await d.getByRole('button', { name: '从 SKILL.md 导入', exact: true }).waitFor();
  await d.locator('[role=dialog] .library-file-input').setInputFiles(file);
  await d.locator('.skill-form').waitFor();
  results.prefilled = await d.locator('.skill-form label:has-text("名称") input').inputValue();
  assert.equal(results.prefilled, WEEKLY.name);
  assert.equal(await d.locator('.skill-form label:has-text("适用场景") input').inputValue(), WEEKLY.whenToUse);
  assert.equal(await d.locator('.skill-form textarea').inputValue(), WEEKLY.body);
  assert.equal((await api('/api/skills')).skills.length, 1, 'Import preview does not save another skill');
  await shot(d, 'skill-import-desktop-20261021.png');
  const importing = receipt(d, '/api/skills');
  await d.locator('.skill-form').getByRole('button', { name: '保存技能', exact: true }).click();
  const imported = await accepted(importing, 201);
  exactSkill(imported, WEEKLY);
  await d.locator('[role=dialog] .settings-row').filter({ hasText: WEEKLY.name }).waitFor();
  skills = (await api('/api/skills')).skills;
  assert.equal(skills.length, 2);
  assert.equal(new Set(skills.map(skill => skill.skillId)).size, 2);
  exactSkill(skills.find(skill => skill.skillId === projectId), PROJECT);
  exactSkill(skills.find(skill => skill.skillId === imported.skillId), WEEKLY);
  results.library = skills.map(skill => skill.name);
  results.saved = skills.map(skill => ({ skillId: skill.skillId, revision: skill.revision }));
  for (const skill of skills) {
    const revisions = (await api(`/api/skills/${skill.skillId}/revisions`)).revisions;
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0].revision, 1);
    assert.equal(revisions[0].body, skill.body);
  }
  const bots = (await api('/api/bots')).bots;
  for (const bot of bots) assert.deepEqual((await api(`/api/bots/${bot.botId}/skills`)).skillIds, [], 'Saving does not enable');
  assert.equal((await api(`/api/bots/${seed.botId}/details`)).routines.length, 0, 'Saving does not create a plan');
  assert.equal((await api('/api/status')).liveRequests, initialStatus.liveRequests);
} catch (error) {
  results.errors.push(error instanceof Error ? error.message : String(error));
} finally {
  try {
    await browser?.close();
  } catch (error) {
    results.errors.push(`Cleanup: ${String(error)}`);
  }
  writeFileSync(`${out}/skill-draft-e2e-20261021.json`, JSON.stringify(results, null, 2));
}
console.log(JSON.stringify(results));
process.exitCode = results.errors.length ? 1 : 0;
