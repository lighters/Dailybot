import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync, writeFileSync } from 'node:fs';

// 群消息：没送达就改写的那条之后不能被发出；回应丢了的同一条再按发送只算一条。参数：种子 JSON、输出目录。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
mkdirSync(out, { recursive: true });
const get = async path => (await fetch(base + path)).json();
const group = await (await fetch(`${base}/api/groups`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ requestId: `e2e-gls-${Date.now()}`, name: '送达验收组', memberBotIds: [seed.meeting] }),
})).json();
const runs = async () => (await get(`/api/groups/${group.groupId}/runs`)).runs.map(run => run.prompt);
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const failures = [];
page.on('pageerror', error => failures.push(error.message));
await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
await page.goto(base);
await page.click('.group-item[aria-label^="打开群聊 送达验收组"]');
await page.waitForSelector('#chat-composer');
const results = {};
// 1. Never reached the host, then rewritten: only the rewrite goes out.
await page.route('**/api/groups/*/messages', route => route.abort('internetdisconnected'), { times: 1 });
await page.fill('#chat-composer', '明天开会');
await page.click('.composer-bottom > button');
await page.waitForTimeout(800);
await page.fill('#chat-composer', '后天开会');
await page.click('.composer-bottom > button');
await page.waitForTimeout(3000);
results.abandoned = await runs();
if (results.abandoned.join() !== '后天开会') failures.push(`放弃的那条不应发出：${results.abandoned.join('、')}`);
// 2. Got in, answer lost, page reloaded, same draft sent again: still one message.
await page.route('**/api/groups/*/messages', async route => { await route.fetch(); await route.abort('connectionreset'); }, { times: 1 });
await page.fill('#chat-composer', '整理纪要');
await page.click('.composer-bottom > button');
await page.waitForTimeout(3000);
await page.reload();
await page.click('.group-item[aria-label^="打开群聊 送达验收组"]');
await page.waitForSelector('#chat-composer');
if (await page.inputValue('#chat-composer') !== '整理纪要') await page.fill('#chat-composer', '整理纪要');
await page.click('.composer-bottom > button');
await page.waitForTimeout(2000);
results.lost = await runs();
if (results.lost.filter(prompt => prompt === '整理纪要').length !== 1) failures.push(`同一条应只有一次：${results.lost.join('、')}`);
await page.screenshot({ path: `${out}/group-lost-send-1280.png` });
await browser.close();
results.failures = failures;
writeFileSync(`${out}/group-lost-send-e2e.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
