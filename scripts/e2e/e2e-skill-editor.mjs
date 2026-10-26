import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Archiving one skill while another is being edited must keep the unsaved edit (lessons-learned 表单只在保存成功后关闭).
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const marker = Math.random().toString(36).slice(2, 7);
async function create(name) {
  const response = await fetch(`${base}/api/skills`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, whenToUse: '合成验收', body: '1. 合成步骤', requestId: `skill-${name}` }),
  });
  if (!response.ok) throw new Error(`create ${name}: ${response.status}`);
}
await create(`周报写法${marker}`);
await create(`晨报写法${marker}`);

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
await page.goto(`${base}/#settings/skills`);
const editing = page.locator('.settings-row', { hasText: `周报写法${marker}` });
await editing.locator('button:has-text("编辑")').click();
const draft = `未保存的修改 ${marker}`;
await page.fill('.skill-form textarea', draft);
const other = page.locator('.settings-row', { hasText: `晨报写法${marker}` });
await other.locator(`button[aria-label="归档 晨报写法${marker}"]`).click();
await other.locator('button:has-text("确认归档")').click();
await page.waitForFunction(name => ![...document.querySelectorAll('.settings-row')].some(row => row.textContent.includes(name)),
  `晨报写法${marker}`);
const kept = await page.locator('.skill-form textarea').count() ? await page.inputValue('.skill-form textarea') : null;
await page.screenshot({ path: `${out}/skill-editor-archive-other-20261021.png` });
// Another device edits the same skill meanwhile: saving must be refused, not overwrite it.
const skills = (await (await fetch(`${base}/api/skills`)).json()).skills;
const target = skills.find(skill => skill.name === `周报写法${marker}`);
const elsewhere = await fetch(`${base}/api/skills/${target.skillId}`, {
  method: 'PATCH',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: target.name, whenToUse: target.whenToUse, body: '另一台设备的修改', expectedRevision: target.revision }),
});
await page.click('.skill-form button:has-text("保存技能")');
await page.waitForSelector('[role=alert], .error, .settings-error', { timeout: 5000 }).catch(() => undefined);
const afterSave = (await (await fetch(`${base}/api/skills`)).json()).skills.find(skill => skill.skillId === target.skillId);
await page.screenshot({ path: `${out}/skill-editor-conflict-20261021.png` });
// An imported SKILL.md left by switching to another skill's editor must not come back on the next 添加技能.
await page.reload();
await page.waitForSelector('.settings-add-actions');
await page.setInputFiles('.settings-add-actions input[type=file]', {
  name: 'SKILL.md',
  mimeType: 'text/markdown',
  buffer: Buffer.from(`---\nname: 导入的技能${marker}\ndescription: 合成\n---\n1. 合成步骤\n`),
});
await page.waitForSelector('.skill-form');
await editing.locator('button:has-text("编辑")').click();
await page.click('.skill-form button:has-text("取消")');
await page.click('.settings-add-actions button:has-text("添加技能")');
const freshName = await page.inputValue('.skill-form label:has-text("名称") input');
await browser.close();
const result = {
  freshAfterImport: freshName === '',
  draftKept: kept === draft,
  kept,
  otherDeviceSaved: elsewhere.ok,
  conflictKeptOtherEdit: afterSave.body === '另一台设备的修改',
};
writeFileSync(`${out}/skill-editor-e2e-20261021.json`, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result));
if (!result.draftKept || !result.otherDeviceSaved || !result.conflictKeptOtherEdit || !result.freshAfterImport) process.exit(1);
