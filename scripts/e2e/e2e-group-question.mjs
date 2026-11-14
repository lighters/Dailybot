import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync, writeFileSync } from 'node:fs';

// #28 决定 3（分支方案）：群里主持的提问卡。参数：seed-group-question.mts 的输出 JSON、输出目录。宿主取 DAILYBOT_E2E_BASE。
const seeded = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const GROUP_ITEM = '.group-item[aria-label^="打开群聊 提问验收组"]';
mkdirSync(out, { recursive: true });
const get = async path => (await fetch(base + path)).json();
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
  await page.locator('.chat-header').waitFor();
  if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
  await page.click(GROUP_ITEM);
  await page.waitForSelector('.group-heading');
  await page.waitForSelector('.sidebar.open', { state: 'detached' });
  await page.waitForTimeout(300);
  return page;
}
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);

// The card is in the group under the host's reply, and not in the host's own chat.
const host = (await get('/api/bots')).bots.find(bot => bot.isMain);
results.inHostChat = (await get(`/api/bots/${host.botId}/chat`)).questions.length;
const hostMessagesBefore = (await get(`/api/bots/${host.botId}/chat`)).messages.length;
expect(results.inHostChat === 0, '群里的提问卡不应出现在主助手单聊');
for (const [width, height] of [[1920, 1080], [375, 812]]) {
  const page = await open(width, height);
  await page.waitForSelector('.group-message .question-card');
  results.widths[width] = { overflow: await overflow(page) };
  expect(!results.widths[width].overflow, `${width} 不应横向滚动`);
  await page.screenshot({ path: `${out}/group-question-pending-${width}.png` });
}

const d = await open(1280, 800);
const card = d.locator('.group-message .question-card');
await card.waitFor();
results.cardText = (await card.textContent()).replace(/\s+/gu, ' ').trim();
await d.screenshot({ path: `${out}/group-question-pending-1280.png` });
await card.getByText('本周', { exact: true }).click();
await card.getByRole('button', { name: '提交回答' }).click();
await d.locator('.message.user', { hasText: '回答《整理前需要确认》' }).waitFor();
let followUp;
for (let i = 0; i < 60; i += 1) {
  const chat = await get(`/api/groups/${seeded.groupId}/chat`);
  followUp = chat.tasks.find(task => task.userAnswers);
  if (followUp && !['queued', 'running'].includes(followUp.status)) break;
  await d.waitForTimeout(250);
}
const chat = await get(`/api/groups/${seeded.groupId}/chat`);
results.questionStatus = chat.questions[0].status;
results.followUp = { origin: followUp.origin, groupId: followUp.groupId, status: followUp.status, answers: followUp.userAnswers?.items };
expect(results.questionStatus === 'answered', '回答后卡片应为已回答');
expect(followUp.groupId === seeded.groupId && followUp.taskId !== seeded.taskId, '回答应在群里起一条新消息');
results.hostChatMessagesAdded = (await get(`/api/bots/${host.botId}/chat`)).messages.length - hostMessagesBefore;
expect(results.hostChatMessagesAdded === 0, '回答不应写进主助手单聊');
await d.waitForTimeout(500);
results.widths[1280] = { overflow: await overflow(d) };
await d.screenshot({ path: `${out}/group-question-answered-1280.png` });

await browser.close();
results.failures = failures;
writeFileSync(`${out}/group-question-e2e.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
