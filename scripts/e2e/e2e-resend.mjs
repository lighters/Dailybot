import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// 重新发送不拿走输入框里给下一条准备的文件（#37）。参数：种子 JSON（seed.mts，主助手有一条失败的消息）、输出目录。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
mkdirSync(out, { recursive: true });

const get = async path => {
  const res = await fetch(base + path);
  if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
  return res.json();
};

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const failures = [];
const errors = [];
const results = { errors, failures };

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.waitForSelector('#chat-composer');
    await page.setInputFiles('input[aria-label="选择要添加的资料文件"]', {
      name: '下一条的文件.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('给下一条消息的文件'),
    });
    await page.waitForSelector('.attachment-chips li');
    const beforeChat = await get(`/api/bots/${seed.main}/chat`);
    const beforeIds = new Set(beforeChat.tasks.map(t => t.taskId));
    await page.locator('button', { hasText: '重新发送' }).first().click();

    let resent;
    for (let i = 0; i < 60; i += 1) {
      const chat = await get(`/api/bots/${seed.main}/chat`);
      const added = chat.tasks.filter(t => !beforeIds.has(t.taskId));
      resent = added[0];
      results.newTasks = added.length;
      if (resent && ['succeeded', 'failed', 'cancelled'].includes(resent.status)) break;
      await page.waitForTimeout(250);
    }

    const fullTask = resent ? await get(`/api/tasks/${resent.taskId}`) : undefined;
    results.resentStatus = resent?.status;
    results.resentContext = fullTask?.libraryContext?.map(n => n.title) ?? [];
    results.pendingAttachments = (await get(`/api/bots/${seed.main}/attachments`)).attachments.map(a => a.title);
    results.chipStillShown = await page.locator('.attachment-chips li').count();

    if (results.newTasks !== 1) failures.push('重新发送应只新建一个任务');
    if (results.resentStatus !== 'succeeded') failures.push('重新发送的新任务应成功完成');
    if (results.resentContext.includes('下一条的文件.txt')) failures.push('重新发送不应带走输入框里的文件');
    if (results.pendingAttachments.join() !== '下一条的文件.txt' || results.chipStillShown !== 1) {
      failures.push('输入框里的文件应留给下一条');
    }

    await page.reload();
    await page.waitForSelector('.attachment-chips li');
    results.chipAfterReload = await page.locator('.attachment-chips li strong').allInnerTexts();
    if (!results.chipAfterReload.includes('下一条的文件.txt')) failures.push('刷新后输入框附件应仍保留');
    await page.screenshot({ path: `${out}/resend-keeps-composer-1280.png` });
  } finally {
    await ctx.close();
  }
} finally {
  await browser.close();
}

if (errors.length) failures.push(`pageerror:${errors.length}`);
writeFileSync(`${out}/resend-e2e.json`, `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
