import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync, writeFileSync } from 'node:fs';

// 一条带文件的消息已经发出、回应却丢了（刷新页面后）：再按发送不能再发一条没带文件的；
// 反过来，没送达就改写的那条之后也不能被发出。参数：种子 JSON、输出目录。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
mkdirSync(out, { recursive: true });
const get = async path => (await fetch(base + path)).json();
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const failures = [];
page.on('pageerror', error => failures.push(error.message));
await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
await page.goto(base);
await page.click('.bot-item[aria-label^="打开 会议助手"]');
await page.waitForSelector('#chat-composer');
const before = (await get(`/api/bots/${seed.meeting}/chat`)).tasks.length;
await page.setInputFiles('input[aria-label="选择要添加的资料文件"]', {
  name: '纪要.txt', mimeType: 'text/plain', buffer: Buffer.from('校验码 LOST-1'),
});
await page.waitForSelector('.attachment-chips li');
// The host admits the message, but its answer never reaches the page.
await page.route('**/api/bots/*/messages', async route => {
  await route.fetch();
  await route.abort('connectionreset');
}, { times: 1 });
await page.fill('#chat-composer', '按附件整理');
await page.click('.composer-bottom > button');
await page.waitForTimeout(1500);
await page.reload();
await page.click('.bot-item[aria-label^="打开 会议助手"]');
await page.waitForSelector('#chat-composer');
const draft = await page.inputValue('#chat-composer');
if (draft !== '按附件整理') await page.fill('#chat-composer', '按附件整理');
await page.click('.composer-bottom > button');
await page.waitForTimeout(1500);
const chat = await get(`/api/bots/${seed.meeting}/chat`);
const added = chat.tasks.length - before;
const sent = chat.tasks.filter(task => task.prompt === '按附件整理');
const results = {
  draftRestored: draft, added, files: sent.map(task => (task.libraryContext ?? []).filter(note => note.attachment).map(note => note.title)),
  notice: await page.locator('.error-banner, [role="alert"]').first().textContent().catch(() => ''),
};
if (added !== 1) failures.push(`应只有一条，实际新增 ${added} 条`);
if (sent.length !== 1 || results.files[0]?.[0] !== '纪要.txt') failures.push('那一条应带着文件');
if (await page.inputValue('#chat-composer') !== '') failures.push('同一条已发出时，草稿应清空');
await page.screenshot({ path: `${out}/chat-lost-response-1280.png` });

// The other way round: the send never reached the host and the user rewrote it. The rewrite goes out; the abandoned
// one never does.
const beforeAbandon = (await get(`/api/bots/${seed.meeting}/chat`)).tasks.length;
await page.route('**/api/bots/*/messages', route => route.abort('internetdisconnected'), { times: 1 });
await page.fill('#chat-composer', '明天提醒我开会');
await page.click('.composer-bottom > button');
await page.waitForTimeout(800);
await page.fill('#chat-composer', '后天提醒我开会');
await page.click('.composer-bottom > button');
await page.waitForTimeout(1500);
const after = (await get(`/api/bots/${seed.meeting}/chat`)).tasks;
results.abandoned = { added: after.length - beforeAbandon, prompts: after.slice(beforeAbandon).map(task => task.prompt) };
if (results.abandoned.prompts.join() !== '后天提醒我开会') failures.push(`放弃的那条不应发出：${results.abandoned.prompts.join('、')}`);
await browser.close();
results.failures = failures;
writeFileSync(`${out}/chat-lost-response-e2e.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
