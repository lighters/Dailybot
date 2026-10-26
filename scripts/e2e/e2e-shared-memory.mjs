import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R4-01 shared memory: Settings → 记忆 adds a memory every assistant uses; a message sent afterwards to any assistant
// freezes it (marked shared) before that assistant's own memories. Usage: node e2e-shared-memory.mjs <out dir>.
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const get = async path => (await fetch(`${base}${path}`)).json();
async function open(width, height) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(`${base}/#settings/memory`);
  await page.waitForSelector('.settings-memory .settings-card');
  await page.waitForTimeout(300);
  return { page, errors };
}
// Add one memory on the desktop, through the form.
{
  const { page, errors } = await open(1280, 720);
  results.title = await page.locator('#settings-section-title').innerText();
  results.emptyText = await page.locator('.settings-memory').innerText();
  await page.screenshot({ path: `${out}/shared-memory-empty-1280.png` });
  await page.locator('.settings-memory button:has-text("添加记忆")').click();
  await page.locator('.settings-memory textarea').fill('称呼我小林（合成验收）');
  await page.locator('.settings-memory button:has-text("保存记忆")').click();
  await page.locator('.settings-memory .settings-row strong').first().waitFor();
  results.saved = (await get('/api/memories')).memories.map(m => m.content);
  // Deleting asks once more; one click alone deletes nothing.
  await page.locator('.settings-memory button[aria-label^="删除记忆"]').click();
  results.confirmShown = await page.locator('.settings-memory button:has-text("确认删除（所有助手）")').isVisible();
  await page.screenshot({ path: `${out}/shared-memory-delete-confirm-1280.png` });
  results.afterOneClick = (await get('/api/memories')).memories.length;
  results.errors1280 = errors;
}
for (const [name, width, height] of [['1280', 1280, 720], ['1920', 1920, 1080], ['375', 375, 812]]) {
  const { page, errors } = await open(width, height);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const smallest = await page.locator('.settings-memory').evaluate(el => Math.min(...[...el.querySelectorAll('*')]
    .filter(node => [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim()))
    .map(node => parseFloat(getComputedStyle(node).fontSize))));
  const nav = await page.locator('.settings-nav button').allInnerTexts();
  await page.screenshot({ path: `${out}/shared-memory-${name}.png` });
  results[name] = { overflow, smallest, nav, errors };
  if (overflow > 0 || smallest < 11 || nav[1]?.trim() !== '记忆' || errors.length) failures.push(name);
}
// Importing from another AI: paste its answer, review the lines, add the checked ones; a password line is never offered.
{
  const { page, errors } = await open(1280, 720);
  await page.locator('.settings-memory button:has-text("从其他 AI 导入")').click();
  await page.locator('.settings-memory textarea').fill([
    '以下是我记得的：', '- 在上海工作（合成验收）', '- 写作偏好：先结论后细节（合成验收）', '- 密码：hunter2', '- 称呼我小林（合成验收）',
  ].join('\n'));
  await page.screenshot({ path: `${out}/shared-memory-import-paste-1280.png` });
  await page.locator('.settings-memory button:has-text("整理")').click();
  await page.locator('.settings-memory input[type=checkbox]').first().waitFor();
  results.importLines = await page.locator('.settings-memory label.check-row').allInnerTexts();
  results.importFocus = await page.evaluate(() => document.activeElement?.textContent ?? '');
  results.importNote = await page.locator('.settings-memory .connector-form .settings-note').first().innerText();
  await page.screenshot({ path: `${out}/shared-memory-import-review-1280.png` });
  await page.locator('.settings-memory button:has-text("添加选中的 2 条")').click();
  await page.locator('.settings-memory button:has-text("从其他 AI 导入")').waitFor();
  results.afterImport = (await get('/api/memories')).memories.map(m => m.content);
  results.errorsImport = errors;
}
// Saying it in a chat: "所有助手都记住……" makes a memory card; confirming adds a second shared memory.
{
  const { page, errors } = await open(1280, 720);
  await page.goto(base);
  await page.locator('#chat-composer').fill('所有助手都记住：周五下午不安排会议（合成验收）');
  await page.keyboard.press('Enter');
  const card = page.locator('.proposal-card:has-text("所有助手记住")');
  await card.waitFor();
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${out}/shared-memory-card-1280.png` });
  await card.locator('button:has-text("确认执行")').click();
  await card.locator('.proposal-result').waitFor();
  results.cardResult = await card.locator('.proposal-result').innerText();
  results.afterCard = (await get('/api/memories')).memories.map(m => m.content);
  results.errorsCard = errors;
}
// Any assistant's next task carries it, marked shared.
const bots = (await get('/api/bots')).bots;
const main = bots.find(bot => bot.isMain);
const sent = await (await fetch(`${base}/api/bots/${main.botId}/messages`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ content: '你好（合成验收）', requestId: `shared-memory-${Date.now()}` }),
})).json();
const taskId = sent.task?.taskId ?? sent.taskId;
results.memoryContext = (await get(`/api/tasks/${encodeURIComponent(taskId)}`)).memoryContext;
await browser.close();
if (results.title !== '记忆' || !results.emptyText.includes('所有助手都会用到') || results.saved?.[0] !== '称呼我小林（合成验收）'
  || !results.memoryContext?.some(m => m.shared === true && m.content === '称呼我小林（合成验收）')
  || !results.confirmShown || results.afterOneClick !== 1 || results.errors1280.length) failures.push('flow');
if (!results.cardResult?.includes('所有助手都会记住') || results.afterCard?.length !== 4 || results.errorsCard.length) failures.push('card');
if (results.importLines?.length !== 2 || !results.importNote?.includes('1 条像密码') || !results.importNote?.includes('1 条重复')
  || !results.importFocus.startsWith('勾选要记住的') || results.afterImport?.length !== 3
  || results.afterImport.some(line => line.includes('hunter2'))
  || results.errorsImport.length) failures.push('import');
writeFileSync(`${out}/shared-memory-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ failures, saved: results.saved, memoryContext: results.memoryContext }));
if (failures.length) process.exit(1);
