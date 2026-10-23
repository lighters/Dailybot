import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync, writeFileSync } from 'node:fs';

// 群里引用了自己的消息后又撤回它：输入框上方的引用随之消失，下一条能发出去。参数：种子 JSON、输出目录。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
mkdirSync(out, { recursive: true });
const post = async (path, body) => (await fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})).json();
const group = await post('/api/groups', { requestId: `e2e-gq-${Date.now()}`, name: '引用验收组', memberBotIds: [seed.meeting] });
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const failures = [];
page.on('pageerror', error => failures.push(error.message));
await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
await page.goto(base);
await page.click('.group-item[aria-label^="打开群聊 引用验收组"]');
await page.fill('#chat-composer', '先记下：周会改到周三');
await page.click('.composer-bottom > button');
const mine = page.locator('.message.user', { hasText: '先记下' });
await mine.waitFor();
await page.waitForTimeout(1500);
await mine.locator('.message-body').hover();
await mine.getByRole('button', { name: '回复这条消息' }).click();
await page.waitForSelector('.composer-quote');
await mine.locator('.message-body').hover();
await mine.getByRole('button', { name: '更多操作' }).click();
await mine.getByRole('menuitem', { name: '撤回这条消息' }).click();
await page.getByRole('alertdialog').getByRole('button', { name: '撤回' }).click();
const gone = await page.waitForSelector('.composer-quote', { state: 'detached', timeout: 5000 }).then(() => true, () => false);
if (!gone) failures.push('撤回后引用仍留在输入框上方');
await page.fill('#chat-composer', '再发一条');
await page.click('.composer-bottom > button');
const sent = await page.locator('.message.user', { hasText: '再发一条' }).waitFor({ timeout: 5000 }).then(() => true, () => false);
if (!sent) failures.push('撤回引用的消息后发不出新消息');
await page.screenshot({ path: `${out}/group-quote-recall-1280.png` });
await browser.close();
writeFileSync(`${out}/group-quote-recall-e2e.json`, JSON.stringify({ gone, sent, failures }, null, 2));
console.log(JSON.stringify({ gone, sent, failures }));
process.exit(failures.length ? 1 : 0);
