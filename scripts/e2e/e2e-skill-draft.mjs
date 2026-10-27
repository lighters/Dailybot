import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
const d = await ctx.newPage();
await d.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
// R2-05 step 2: the seeded skill draft card (seed-skill-draft.mts) is saved only on 保存为技能 ...
await d.goto(base);
await d.waitForSelector('.proposal-card:has-text("技能草稿")');
await d.$eval('.proposal-card', (e) => e.scrollIntoView({ block: 'center' }));
await d.waitForTimeout(300);
await d.screenshot({ path: `${out}/skill-draft-pending-desktop-20261021.png` });
results.before = (await (await fetch(`${base}/api/skills`)).json()).skills.length;
await d.click('.proposal-card button:has-text("保存为技能")');
await d.waitForSelector('.proposal-card .proposal-result');
results.result = await d.$eval('.proposal-card .proposal-result', (e) => e.textContent);
results.after = (await (await fetch(`${base}/api/skills`)).json()).skills.map((s) => s.name);
// ... and a SKILL.md fills the new-skill form, which the user saves.
const file = `${out}/weekly-SKILL.md`;
writeFileSync(file, '---\nname: 周报（合成）\ndescription: 用户要每周进展周报时\n---\n\n1. 汇总本周变化\n2. 列下周计划\n');
await d.goto(`${base}/#settings/skills`);
await d.waitForSelector('[role=dialog] button:has-text("从 SKILL.md 导入")');
await d.setInputFiles('[role=dialog] .library-file-input', file);
await d.waitForSelector('.skill-form');
results.prefilled = await d.$eval('.skill-form label:has-text("名称") input', (e) => e.value);
await d.screenshot({ path: `${out}/skill-import-desktop-20261021.png` });
await d.click('.skill-form button:has-text("保存技能")');
await d.waitForSelector('[role=dialog] .settings-row:has-text("周报（合成）")');
results.library = (await (await fetch(`${base}/api/skills`)).json()).skills.map((s) => s.name);
writeFileSync(`${out}/skill-draft-e2e-20261021.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
