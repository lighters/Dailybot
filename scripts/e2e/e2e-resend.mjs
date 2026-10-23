import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync, writeFileSync } from 'node:fs';

// 重新发送不拿走输入框里给下一条准备的文件（#37）。参数：种子 JSON（seed.mts，主助手有一条失败的消息）、输出目录。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
mkdirSync(out, { recursive: true });
const get = async path => (await fetch(base + path)).json();
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const failures = [];
const results = {};
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
page.on('pageerror', error => failures.push(error.message));
await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
await page.goto(base);
await page.waitForSelector('#chat-composer');
await page.setInputFiles('input[aria-label="选择要添加的资料文件"]', {
  name: '下一条的文件.txt', mimeType: 'text/plain', buffer: Buffer.from('给下一条消息的文件'),
});
await page.waitForSelector('.attachment-chips li');
const before = (await get(`/api/bots/${seed.main}/chat`)).tasks.length;
await page.locator('button', { hasText: '重新发送' }).first().click();
for (let i = 0; i < 40; i += 1) {
  if ((await get(`/api/bots/${seed.main}/chat`)).tasks.length > before) break;
  await page.waitForTimeout(250);
}
const chat = await get(`/api/bots/${seed.main}/chat`);
results.newTasks = chat.tasks.length - before;
results.pendingAttachments = (await get(`/api/bots/${seed.main}/attachments`)).attachments.map(a => a.title);
results.chipStillShown = await page.locator('.attachment-chips li').count();
if (results.newTasks !== 1) failures.push('重新发送应只新建一个任务');
if (results.pendingAttachments.join() !== '下一条的文件.txt' || results.chipStillShown !== 1) failures.push('输入框里的文件应留给下一条');
await page.screenshot({ path: `${out}/resend-keeps-composer-1280.png` });
await browser.close();
results.failures = failures;
writeFileSync(`${out}/resend-e2e.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
