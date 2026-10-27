import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
async function page(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return p;
}
// R2-05 step 1: add a skill in Settings → enable it for the meeting assistant → the next task freezes it.
const d = await page({ width: 1280, height: 720 });
await d.goto(`${base}/#settings/skills`);
await d.waitForSelector('[role=dialog] button:has-text("添加技能")');
await d.screenshot({ path: `${out}/skills-empty-desktop-20261021.png` });
await d.click('[role=dialog] button:has-text("添加技能")');
await d.fill('.skill-form label:has-text("名称") input', '项目晨报（合成）');
await d.fill('.skill-form label:has-text("适用场景") input', '用户要每日项目晨报或进展汇总时');
await d.fill('.skill-form textarea', '1. 列出昨天以来的变化\n2. 风险单列\n3. 待办写负责人和期限，缺的写“待核”');
await d.click('.skill-form button:has-text("保存技能")');
await d.waitForSelector('[role=dialog] .settings-row:has-text("项目晨报（合成）")');
await d.screenshot({ path: `${out}/skills-settings-desktop-20261021.png` });
results.settingsRow = await d.$eval('[role=dialog] .settings-row:has-text("项目晨报（合成）")', (e) => e.textContent);
await d.goto(base);
await d.waitForSelector('.bot-item');
await d.click('.bot-item[aria-label^="打开 会议助手"]');
await d.click('.bot-heading');
await d.click('.panel-link:has-text("技能")');
await d.waitForSelector('[aria-label="启用技能 项目晨报（合成）"]');
await d.click('[aria-label="启用技能 项目晨报（合成）"]');
await d.waitForSelector('[aria-label="启用技能 项目晨报（合成）"][aria-checked="true"]');
await d.$eval('[aria-label="启用技能 项目晨报（合成）"]', (e) => e.scrollIntoView({ block: 'center' }));
await d.waitForTimeout(300);
await d.screenshot({ path: `${out}/skills-bot-desktop-20261021.png` });
// A plan can name the skill: the form offers it and the row says so.
await d.click('[aria-label="返回详情"]');
await d.waitForSelector('button[aria-label="添加计划"]');
await d.click('button[aria-label="添加计划"]');
await d.fill('.details-form label:has-text("名称") input', '每日晨报（合成）');
await d.fill('.details-form label:has-text("任务内容") textarea', '出今天的项目晨报');
await d.selectOption('.details-form label:has-text("按技能执行") select', { label: '项目晨报（合成）' });
await d.screenshot({ path: `${out}/skills-plan-form-desktop-20261021.png` });
await d.click('.details-form button.details-primary');
await d.waitForSelector('.panel-row:has-text("每日晨报（合成）")');
results.planRow = await d.$eval('.panel-row:has-text("每日晨报（合成）")', (e) => e.textContent);

await d.fill('#chat-composer', '合成检查：出今天的项目晨报');
await d.click('.composer-bottom > button');
let run;
for (let i = 0; i < 40; i++) {
  const chat = await (await fetch(`${base}/api/bots/${seed.meeting}/chat`)).json();
  run = chat.tasks.find((t) => t.prompt.startsWith('合成检查'));
  if (run) break;
  await d.waitForTimeout(250);
}
const full = await (await fetch(`${base}/api/tasks/${run.taskId}`)).json();
results.frozen = full.skillSnapshot?.map((s) => ({ name: s.name, revision: s.revision }));
const m = await page({ width: 375, height: 812 });
await m.goto(`${base}/#settings/skills`);
await m.waitForSelector('[role=dialog] .settings-row:has-text("项目晨报（合成）")');
await m.screenshot({ path: `${out}/skills-settings-phone-20261021.png` });
results.phone = { horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth) };
writeFileSync(`${out}/skills-e2e-20261021.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
