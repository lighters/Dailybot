import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-05: a skill's earlier versions are listed in its editor; restoring one saves it as the next version; a skill
// can also be allowed in handoffs.
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const json = { 'content-type': 'application/json' };
const marker = Math.random().toString(36).slice(2, 6);
async function call(path, body, method = 'POST') {
  const response = await fetch(`${base}${path}`, { method, headers: json, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status}`);
  return response.json();
}
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
for (const [name, width] of [['desktop', 1280], ['wide', 1920], ['phone', 375]]) {
  const skillName = `晨报写法 ${name} ${marker}`;
  const created = await call('/api/skills', { name: skillName, whenToUse: '出晨报时', body: '1. 第一版做法', requestId: `h-${name}-${marker}` });
  await call(`/api/skills/${created.skillId}`, { name: skillName, whenToUse: '出晨报时', body: '1. 第二版做法', expectedRevision: 1 }, 'PATCH');
  const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(`${base}/#settings/skills`);
  await page.locator('.settings-row', { hasText: skillName }).locator('button:has-text("编辑")').click();
  const history = page.locator('.skill-history');
  await history.locator('summary').click();
  await history.locator('li').first().scrollIntoViewIfNeeded();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/skill-history-${name}-20261022.png` });
  await history.locator('li', { hasText: '第 1 版' }).locator('button:has-text("恢复这一版")').click();
  await page.locator('.settings-row', { hasText: skillName }).filter({ hasText: '第 3 版' }).waitFor();
  const skills = await (await fetch(`${base}/api/skills`)).json();
  const after = skills.skills.find(skill => skill.skillId === created.skillId);
  results[name] = { revision: after.revision, body: after.body, overflow, errors };
  if (after.revision !== 3 || after.body !== '1. 第一版做法' || overflow > 0 || errors.length) failures.push(name);
  // The handoff scope: tick it in the editor, save, and the row says so.
  await page.locator('.settings-row', { hasText: skillName }).locator('button:has-text("编辑")').click();
  await page.locator('.skill-handoff input').check();
  await page.screenshot({ path: `${out}/skill-handoff-${name}-20261022.png` });
  await page.click('.skill-form button:has-text("保存技能")');
  await page.locator('.settings-row', { hasText: skillName }).filter({ hasText: '交办时也可用' }).waitFor();
  const saved = (await (await fetch(`${base}/api/skills`)).json()).skills.find(skill => skill.skillId === created.skillId);
  results[name].forHandoffs = saved.forHandoffs === true;
  if (!results[name].forHandoffs) failures.push(`${name}-handoff`);
}
await browser.close();
writeFileSync(`${out}/skill-history-e2e-20261022.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
