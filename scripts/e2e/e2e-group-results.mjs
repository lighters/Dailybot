import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync, writeFileSync } from 'node:fs';

// issue #28 决定 2（分支方案）：群里的回复存为成果。参数：种子 JSON、输出目录。宿主地址取 DAILYBOT_E2E_BASE（默认 4391）。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const GROUP_ITEM = '.group-item[aria-label^="打开群聊 成果验收组"]';
mkdirSync(out, { recursive: true });
const get = async path => (await fetch(base + path)).json();
const post = async (path, body) => (await fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})).json();

const group = await post('/api/groups', {
  requestId: `e2e-group-results-${Date.now()}`, name: '成果验收组', memberBotIds: [seed.meeting, seed.research],
});
const sent = await post(`/api/groups/${group.groupId}/messages`, {
  content: '整理本周进展', requestId: `e2e-group-results-m-${Date.now()}`, mentions: [seed.meeting],
});
for (let i = 0; i < 60; i += 1) {
  const task = await get(`/api/tasks/${sent.taskId}`);
  if (!['queued', 'running'].includes(task.status)) break;
  await new Promise(resolve => setTimeout(resolve, 250));
}
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = { groupId: group.groupId, widths: {} };
const failures = [];
const expect = (ok, what) => { if (!ok) failures.push(what); };

async function open(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', error => failures.push(`${width}: ${error.message}`));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
  await page.click(GROUP_ITEM);
  await page.waitForSelector('.group-heading');
  await page.waitForSelector('.sidebar.open', { state: 'detached' });
  await page.waitForTimeout(300);
  return page;
}
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);

const d = await open(1280, 800);
const member = d.locator('.group-message', { hasText: '会议助手' }).last();
const save = member.locator('.result-save-action button', { hasText: '保存为成果' });
results.saveLabel = await save.textContent();
await d.screenshot({ path: `${out}/group-results-before-1280.png` });
await save.click();
await member.locator('.result-save-action', { hasText: '已保存为成果' }).waitFor();
results.savedLine = await member.locator('.result-save-action').textContent();
await d.screenshot({ path: `${out}/group-results-saved-1280.png` });
const saved = (await get('/api/deliverables?selection=saved')).deliverables;
results.saved = saved.map(item => ({ title: item.title, botName: item.botName, groupName: item.groupName }));
expect(saved.length === 1 && saved[0].groupName === '成果验收组', '成果应记下群名');

// 成果 lists it with its group; opening it comes back to the reply in the group.
await d.click('.rail-results');
await d.waitForSelector('.result-entry');
results.entry = await d.locator('.result-entry .result-open span').first().textContent();
expect(results.entry.includes('群聊《成果验收组》'), '成果行应写来源群聊');
await d.screenshot({ path: `${out}/group-results-panel-1280.png` });
await d.click('.result-entry .result-open');
await d.waitForFunction(() => document.activeElement?.classList.contains('group-message'));
results.focused = await d.evaluate(() => document.activeElement?.id ?? '');
expect(results.focused.endsWith('-assistant'), '打开成果应回到群里的那条回复');
results.widths[1280] = { overflow: await overflow(d) };

for (const [width, height] of [[1920, 1080], [375, 812]]) {
  const page = await open(width, height);
  await page.locator('.group-message .result-save-action').last().scrollIntoViewIfNeeded();
  results.widths[width] = { overflow: await overflow(page) };
  expect(!results.widths[width].overflow, `${width} 不应横向滚动`);
  await page.screenshot({ path: `${out}/group-results-saved-${width}.png` });
}

// 不算成果 takes it out again; the reply stays in the group.
// Since 继续修改 (#41) a saved member reply has two buttons; this one is 不算成果.
await d.locator('.group-message', { hasText: '会议助手' }).last().locator('.result-save-action button', { hasText: '不算成果' }).click();
await d.locator('.group-message', { hasText: '会议助手' }).last().locator('.result-save-action button', { hasText: '保存为成果' }).waitFor();
results.savedAfterRemove = (await get('/api/deliverables?selection=saved')).deliverables.length;
expect(results.savedAfterRemove === 0, '不算成果后不再列在已保存');

await browser.close();
results.failures = failures;
writeFileSync(`${out}/group-results-e2e.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
