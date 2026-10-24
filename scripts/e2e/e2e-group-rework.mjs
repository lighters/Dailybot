import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync, writeFileSync } from 'node:fs';

// 在群里继续修改成果（#28 决定 2 的后续，分支方案）。参数：种子 JSON、输出目录。宿主取 DAILYBOT_E2E_BASE（默认 4391）。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const GROUP_ITEM = '.group-item[aria-label^="打开群聊 改稿验收组"]';
mkdirSync(out, { recursive: true });
const get = async path => (await fetch(base + path)).json();
const post = async (path, body) => (await fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})).json();
async function settle(taskId) {
  for (let i = 0; i < 60; i += 1) {
    if (!['queued', 'running'].includes((await get(`/api/tasks/${taskId}`)).status)) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
const group = await post('/api/groups', {
  requestId: `e2e-rework-${Date.now()}`, name: '改稿验收组', memberBotIds: [seed.meeting, seed.research],
});
const first = await post(`/api/groups/${group.groupId}/messages`, {
  content: '写一版周报', requestId: `e2e-rework-1-${Date.now()}`, mentions: [seed.meeting],
});
await settle(first.taskId);
const chat0 = await get(`/api/groups/${group.groupId}/chat`);
const member = chat0.delegatedTasks.find(task => task.parentTaskId === first.taskId);
await post(`/api/tasks/${member.taskId}/deliverable`, { saved: true });

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = { widths: {} };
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
  await page.waitForSelector('.sidebar.open', { state: 'detached' });
  await page.waitForTimeout(300);
  return { page, ctx };
}
for (const [width, height] of [[1920, 1080], [375, 812], [1280, 800]]) {
  const { page, ctx } = await open(width, height);
  const reply = page.locator('.group-message', { hasText: '会议助手' }).last();
  await reply.locator('.result-save-action button', { hasText: '继续修改' }).click();
  await page.waitForSelector('.revision-chip');
  results.widths[width] = {
    chip: await page.locator('.revision-chip').textContent(),
    draft: await page.locator('#chat-composer').inputValue(),
    overflow: await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth),
  };
  expect(results.widths[width].draft.startsWith('@会议助手 '), `${width}: 草稿应以 @作者 开头`);
  expect(!results.widths[width].overflow, `${width}: 不应横向滚动`);
  await page.screenshot({ path: `${out}/group-rework-chip-${width}.png` });
  if (width !== 1280) {
    await page.locator('.revision-chip button').click();
    await ctx.close();
    continue;
  }
  await page.click('#chat-composer');
  await page.keyboard.press('End');
  await page.keyboard.type('加上风险');
  await page.click('.composer-bottom > button');
  await page.waitForSelector('.revision-chip', { state: 'detached' });
  let parent;
  for (let i = 0; i < 60; i += 1) {
    const chat = await get(`/api/groups/${group.groupId}/chat`);
    parent = chat.tasks.find(task => task.groupReworks);
    if (parent && !['queued', 'running'].includes(parent.status)) break;
    await page.waitForTimeout(250);
  }
  const chat = await get(`/api/groups/${group.groupId}/chat`);
  const child = chat.delegatedTasks.find(task => task.parentTaskId === parent.taskId);
  results.child = { revisionOf: child.revisionOf, status: child.status };
  expect(Boolean(child.revisionOf), '成员任务应带上要修改的成果');
  const latest = page.locator('.group-message', { hasText: '会议助手' }).last();
  await latest.locator('.result-save-action button', { hasText: '保存为成果' }).click();
  await latest.locator('.result-save-action', { hasText: '已保存为成果' }).waitFor();
  const saved = (await get('/api/deliverables?selection=saved')).deliverables.filter(d => d.groupId === group.groupId);
  results.saved = saved.map(d => ({ version: d.version, groupName: d.groupName }));
  expect(saved.some(d => d.version === 2), '存下的应是第 2 版');
  await page.screenshot({ path: `${out}/group-rework-saved-1280.png` });
  await ctx.close();
}
await browser.close();
results.failures = failures;
writeFileSync(`${out}/group-rework-e2e.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
