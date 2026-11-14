import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { mkdirSync, writeFileSync } from 'node:fs';

// issue #28 第 1 项：群里的本次附件。参数：种子 JSON、输出目录。宿主地址取 DAILYBOT_E2E_BASE（默认 4391）。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const CHECK = '校验码 GA-7Q3-群附件';
const GROUP_ITEM = '.group-item[aria-label^="打开群聊 附件验收组"]';
mkdirSync(out, { recursive: true });
const get = async path => (await fetch(base + path)).json();
const post = async (path, body) => (await fetch(base + path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})).json();

const group = await post('/api/groups', {
  requestId: `e2e-group-attach-${Date.now()}`, name: '附件验收组', memberBotIds: [seed.meeting, seed.research],
});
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
  await page.locator('.chat-header').waitFor();
  if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
  await page.click(GROUP_ITEM);
  await page.waitForSelector('.group-heading');
  await page.waitForSelector('.sidebar.open', { state: 'detached' });
  await page.waitForTimeout(300);
  return page;
}

async function overflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
}

// Desktop 1280: add, reload keeps the chip, keyboard reaches +, send with @, members read the frozen file.
const d = await open(1280, 800);
const plus = d.locator('.composer .composer-plus');
results.plusLabel = await plus.getAttribute('aria-label');
await d.setInputFiles('input[aria-label="选择要附带的文件"]', {
  name: '周会纪要.txt', mimeType: 'text/plain', buffer: Buffer.from(`周会结论：\n${CHECK}\n负责人：林宁，周五前\n`),
});
await d.waitForSelector('.attachment-chips li');
results.chip = await d.$eval('.attachment-chips li', e => e.textContent);
expect(!results.chip.includes('保存为资料'), '群附件芯片不应有“保存为资料”');
const hostChat = await get(`/api/bots/${seed.main}/attachments`);
expect(hostChat.attachments.length === 0, '群附件不应出现在主助手单聊');
await d.reload();
if (await d.locator('.mobile-menu').isVisible()) await d.click('.mobile-menu');
await d.click(GROUP_ITEM);
await d.waitForSelector('.attachment-chips li');
results.chipAfterReload = await d.$eval('.attachment-chips li strong', e => e.textContent);
await d.focus('#chat-composer');
await d.keyboard.press('Shift+Tab');
results.focusAfterShiftTab = await d.evaluate(() => document.activeElement?.getAttribute('aria-label'));
expect(results.focusAfterShiftTab === results.plusLabel, '键盘应能从输入框退到 +');
results.plusFocusOutline = await d.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
await d.screenshot({ path: `${out}/group-attach-chip-1280.png` });

await d.click('#chat-composer');
await d.keyboard.type('@会');
await d.keyboard.press('Enter');
await d.keyboard.type('按附件整理负责人和截止时间');
await d.click('.composer-bottom > button');
let parent;
for (let i = 0; i < 60; i += 1) {
  const runs = (await get(`/api/groups/${group.groupId}/runs`)).runs;
  parent = runs[0];
  if (parent && !['queued', 'running'].includes(parent.status)) break;
  await d.waitForTimeout(250);
}
const full = await get(`/api/tasks/${parent.taskId}`);
const attached = task => (task.libraryContext ?? []).filter(note => note.attachment);
results.parentStatus = full.status;
results.parentAttachment = attached(full).map(note => ({
  title: note.title, hasCheck: note.content.includes(CHECK), revision: note.revision,
}));
const chat = await get(`/api/groups/${group.groupId}/chat`);
const children = chat.delegatedTasks.filter(task => task.parentTaskId === parent.taskId);
results.members = [];
for (const child of children) {
  const record = await get(`/api/tasks/${child.taskId}`);
  results.members.push({
    name: record.botSnapshot.name, status: record.status,
    attachment: attached(record).map(note => ({ title: note.title, hasCheck: note.content.includes(CHECK) })),
  });
}
expect(results.parentAttachment.length === 1 && results.parentAttachment[0].hasCheck, '主持应读到附件校验内容');
expect(results.members.length === 1 && results.members[0].attachment[0]?.hasCheck, '被 @ 的成员应读到同一附件');
results.pendingAfterSend = (await get(`/api/groups/${group.groupId}/attachments`)).attachments.length;
expect(results.pendingAfterSend === 0, '发送后附件应用掉');
await d.waitForSelector('.group-order');
results.sentLine = await d.$$eval('.group-order', nodes => nodes.map(node => node.textContent));
expect(results.sentLine.some(line => line === '附件：周会纪要.txt'), '已发消息下应写附件名');
results.widths[1280] = { overflow: await overflow(d) };
await d.screenshot({ path: `${out}/group-attach-sent-1280.png` });

// 1920 and 375: the + and a pending chip in the same composer.
for (const [width, height] of [[1920, 1080], [375, 812]]) {
  const page = await open(width, height);
  if (width === 1920) {
    // Dropped on the conversation, like a file dragged in from Finder.
    const dropped = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['# 第二份\n仅用于截图'], '第二份材料.md', { type: 'text/markdown' }));
      return data;
    });
    await page.dispatchEvent('.group-conversation', 'drop', { dataTransfer: dropped });
  } else {
    await page.setInputFiles('input[aria-label="选择要附带的文件"]', {
      name: '第二份材料.md', mimeType: 'text/markdown', buffer: Buffer.from('# 第二份\n仅用于截图'),
    });
  }
  await page.waitForSelector('.attachment-chips li');
  results.widths[width] = { overflow: await overflow(page) };
  expect(!results.widths[width].overflow, `${width} 不应横向滚动`);
  await page.screenshot({ path: `${out}/group-attach-chip-${width}.png` });
  await page.click('.attachment-chips li button');
  await page.waitForSelector('.attachment-chips', { state: 'detached' });
}

await browser.close();
results.failures = failures;
writeFileSync(`${out}/group-attach-e2e.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
