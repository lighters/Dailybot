import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Skill editor: archiving another skill preserves unsaved edits, 409 conflict keeps remote edit + local draft
// with visible error, and switching away from an imported SKILL.md clears residue before the next 添加技能.
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
if (!out) throw new Error('Expected output directory');
mkdirSync(out, { recursive: true });

const marker = Math.random().toString(36).slice(2, 7);
const weeklyName = `周报写法${marker}`;
const morningName = `晨报写法${marker}`;
const importedName = `导入的技能${marker}`;
const conflictText = '技能已被修改，请刷新后再改';

async function createSkill(name) {
  const response = await fetch(`${base}/api/skills`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, whenToUse: '合成验收', body: '1. 合成步骤', requestId: `skill-${name}` }),
  });
  if (!response.ok) throw new Error(`create ${name}: ${response.status}`);
  return response.json();
}

async function listSkills() {
  const response = await fetch(`${base}/api/skills`);
  assert.equal(response.status, 200, `/api/skills: HTTP ${response.status}`);
  return (await response.json()).skills;
}

const weeklyCreated = await createSkill(weeklyName);
const morningCreated = await createSkill(morningName);

const result = {
  weeklySkillId: weeklyCreated.skillId,
  morningSkillId: morningCreated.skillId,
  pageErrors: [],
};
let browser;
let context;

try {
  browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
  context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.on('pageerror', error => result.pageErrors.push(error.message));

  await page.goto(`${base}/#settings/skills`);
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  const weeklyRow = dialog.locator('.settings-row', { hasText: weeklyName });
  const morningRow = dialog.locator('.settings-row', { hasText: morningName });
  await weeklyRow.waitFor();
  await morningRow.waitFor();

  await weeklyRow.getByRole('button', { name: '编辑', exact: true }).click();
  const form = dialog.locator('.skill-form');
  await form.waitFor();
  const draft = `未保存的修改 ${marker}`;
  const bodyInput = form.locator('textarea');
  assert.equal(await bodyInput.count(), 1);
  await bodyInput.fill(draft);

  await morningRow.getByRole('button', { name: `归档 ${morningName}`, exact: true }).click();
  const archiveReq = page.waitForResponse(
    res => res.url() === `${base}/api/skills/${morningCreated.skillId}/archive` && res.request().method() === 'POST',
  );
  const reloadAfterArchive = page.waitForResponse(
    res => res.url() === `${base}/api/skills` && res.request().method() === 'GET',
  );
  await morningRow.getByRole('button', { name: '确认归档（不可恢复）', exact: true }).click();
  const [archiveRes, listAfterArchiveRes] = await Promise.all([archiveReq, reloadAfterArchive]);
  result.archiveStatus = archiveRes.status();
  assert.equal(archiveRes.status(), 200);
  assert.equal(listAfterArchiveRes.status(), 200);
  await morningRow.waitFor({ state: 'detached' });

  const kept = await bodyInput.inputValue();
  const afterArchiveSkills = await listSkills();
  result.kept = kept;
  result.draftKept = kept === draft;
  result.archivedRemoved = !afterArchiveSkills.some(skill => skill.skillId === morningCreated.skillId);
  await page.screenshot({ path: `${out}/skill-editor-archive-other-20261021.png` });

  // Another device edits the same skill meanwhile: saving must return 409, show error, and keep remote + draft.
  const target = afterArchiveSkills.find(skill => skill.skillId === weeklyCreated.skillId);
  assert(target, 'Expected weekly skill to remain active');
  const elsewhere = await fetch(`${base}/api/skills/${target.skillId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: target.name,
      whenToUse: target.whenToUse,
      body: '另一台设备的修改',
      expectedRevision: target.revision,
    }),
  });
  result.otherDeviceStatus = elsewhere.status;
  result.otherDeviceSaved = elsewhere.ok;
  assert.equal(elsewhere.status, 200);

  const conflictReq = page.waitForResponse(
    res => res.url() === `${base}/api/skills/${target.skillId}` && res.request().method() === 'PATCH',
  );
  await form.getByRole('button', { name: '保存技能', exact: true }).click();
  const conflictRes = await conflictReq;
  const conflictBody = await conflictRes.json();
  result.conflictStatus = conflictRes.status();
  result.conflictApiError = conflictBody.error;
  assert.equal(conflictRes.status(), 409);

  const alert = dialog.locator('p.error[role="alert"]');
  await alert.waitFor({ state: 'visible' });
  const visibleError = (await alert.textContent())?.trim() ?? '';
  const draftAfterConflict = await bodyInput.inputValue();
  const afterSaveSkills = await listSkills();
  const afterSaveTarget = afterSaveSkills.find(skill => skill.skillId === target.skillId);
  result.visibleConflictError = visibleError;
  result.conflictErrorShown = visibleError === conflictText;
  result.conflictDraftKept = draftAfterConflict === draft;
  result.conflictKeptOtherEdit = afterSaveTarget?.body === '另一台设备的修改' && afterSaveTarget?.revision === 2;
  await page.screenshot({ path: `${out}/skill-editor-conflict-20261021.png` });

  // An imported SKILL.md left by switching to another skill's editor must not come back on the next 添加技能.
  const reloadReq = page.waitForResponse(
    res => res.url() === `${base}/api/skills` && res.request().method() === 'GET' && res.status() === 200,
  );
  await page.reload();
  await reloadReq;
  const addButton = dialog.getByRole('button', { name: '添加技能', exact: true });
  const importButton = dialog.getByRole('button', { name: '从 SKILL.md 导入', exact: true });
  await addButton.waitFor();
  await importButton.waitFor();

  await dialog.locator('.settings-add-actions input[type="file"]').setInputFiles({
    name: 'SKILL.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(`---\nname: ${importedName}\ndescription: 合成\n---\n1. 合成步骤\n`),
  });
  await form.waitFor();
  const prefilledName = await form.getByLabel('名称', { exact: true }).inputValue();
  assert.equal(prefilledName, importedName);

  await dialog.locator('.settings-row', { hasText: weeklyName }).getByRole('button', { name: '编辑', exact: true }).click();
  await page.waitForFunction(expected => {
    const input = document.querySelector('.skill-form label input');
    return input instanceof HTMLInputElement && input.value === expected;
  }, weeklyName);
  assert.equal(await bodyInput.inputValue(), '另一台设备的修改');

  await form.getByRole('button', { name: '取消', exact: true }).click();
  await addButton.waitFor();
  await addButton.click();
  await form.waitFor();

  const freshName = await form.getByLabel('名称', { exact: true }).inputValue();
  const freshWhen = await form.getByLabel('适用场景', { exact: true }).inputValue();
  const freshBody = await bodyInput.inputValue();
  const freshHandoffs = await form.locator('.skill-handoff input[type="checkbox"]').isChecked();
  const finalSkills = await listSkills();

  result.freshAfterImport = freshName === '' && freshWhen === '' && freshBody === '' && !freshHandoffs;
  result.finalSkillIds = finalSkills.map(skill => skill.skillId);
  result.noImportLeak = finalSkills.length === 1 && finalSkills[0].skillId === weeklyCreated.skillId;
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error);
} finally {
  try {
    await context?.close();
    await browser?.close();
  } catch (error) {
    result.cleanupError = error instanceof Error ? error.message : String(error);
  }
  writeFileSync(`${out}/skill-editor-e2e-20261021.json`, `${JSON.stringify(result, null, 2)}\n`);
}

console.log(JSON.stringify(result));
const ok = !result.error
  && !result.cleanupError
  && result.pageErrors.length === 0
  && result.draftKept
  && result.archivedRemoved
  && result.otherDeviceSaved
  && result.conflictStatus === 409
  && result.conflictErrorShown
  && result.conflictDraftKept
  && result.conflictKeptOtherEdit
  && result.freshAfterImport
  && result.noImportLeak;
if (!ok) process.exit(1);
