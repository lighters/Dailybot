import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// Tonight's new controls are reachable by keyboard and show a focus ring: plan page actions and earlier runs,
// skill handoff checkbox and history. Each control is focused with the keyboard (Tab) and its outline is read.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const json = { 'content-type': 'application/json' };
async function post(path, body, method = 'POST') {
  return (await fetch(`${base}${path}`, { method, headers: json, body: JSON.stringify(body) })).json();
}
const marker = Math.random().toString(36).slice(2, 6);
const plan = await post(`/api/bots/${seed.meeting}/routines`, {
  name: `焦点检查 ${marker}`, prompt: '合成检查', requestId: `focus-${marker}`,
  schedule: { kind: 'calendar', timeZone: 'Asia/Shanghai', weekdays: [1], times: ['09:00'] },
});
const skill = await post('/api/skills', { name: `焦点技能 ${marker}`, whenToUse: '合成', body: '1. 第一版', requestId: `fs-${marker}` });
await post(`/api/skills/${skill.skillId}`, { name: skill.name, whenToUse: '合成', body: '1. 第二版', expectedRevision: 1 }, 'PATCH');

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
const results = {};
async function tabTo(locator, name, limit = 80) {
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press('Tab');
    if (await locator.evaluate(node => node === document.activeElement)) {
      const outline = await locator.evaluate(node => {
        const style = getComputedStyle(node);
        return { outline: style.outlineStyle !== 'none' && style.outlineWidth !== '0px', boxShadow: style.boxShadow !== 'none' };
      });
      await page.screenshot({ path: `${out}/focus-${name}.png` });
      results[name] = { reached: true, tabs: i + 1, visible: outline.outline || outline.boxShadow };
      return;
    }
  }
  results[name] = { reached: false };
}
await page.goto(base);
await page.click('.bot-item[aria-label^="打开 会议助手"]');
await page.click('.bot-heading');
await page.click(`.panel-row-main:has-text("焦点检查 ${marker}")`);
await tabTo(page.locator('.routine-last-run button:has-text("现在运行一次")'), 'run-now');
await page.goto(`${base}/#settings/skills`);
await page.locator('.settings-row', { hasText: skill.name }).locator('button:has-text("编辑")').click();
await tabTo(page.locator('.skill-handoff input'), 'skill-handoff');
await tabTo(page.locator('.skill-history summary'), 'skill-history');
await browser.close();
const failures = Object.entries(results).filter(([, r]) => !r.reached || !r.visible).map(([name]) => name);
writeFileSync(`${out}/focus-e2e-20261022.json`, `${JSON.stringify({ plan: plan.id, results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
