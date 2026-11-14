import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const F = new URL('../../tests/fixtures/', import.meta.url).pathname;

mkdirSync(out, { recursive: true });
const failures = [];
const errors = [];
const results = { errors, failures };

async function getJson(path) {
  const res = await fetch(`${base}${path}`);
  if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
  return res.json();
}

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
async function openPage(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('pageerror', err => errors.push(String(err)));
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return { ctx, p };
}

try {
  const { ctx: dCtx, p: d } = await openPage({ width: 1280, height: 720 });
  try {
    await d.goto(base);
    await d.waitForSelector('.bot-item');
    await d.click('.bot-item[aria-label^="打开 会议助手"]');
    await d.waitForSelector('.library-context-line');

    // 1. A PDF through 添加资料 becomes a this-message-only chip, not a note.
    await d.setInputFiles('input[aria-label="选择要添加的资料文件"]', F + 'sample.pdf');
    await d.waitForSelector('.attachment-chips li');
    await d.waitForFunction(() => (document.querySelector('.library-context-line')?.textContent ?? '').includes('1 个本次附件'));
    results.chip = await d.$eval('.attachment-chips li', e => e.textContent);
    results.line = await d.$eval('.library-context-line', e => e.textContent);
    const details1 = await getJson(`/api/bots/${seed.meeting}/details`);
    results.libraryCountAfterAttach = details1.library.length;
    await d.screenshot({ path: `${out}/attachment-chip-desktop-20261018.png` });
    if (!results.chip?.includes('sample.pdf') || !results.chip.includes('仅本次')) failures.push('chip-missing-sample-pdf');
    if (results.libraryCountAfterAttach !== 1) failures.push('attach-modified-library');

    // 2. A reload keeps the pending attachment.
    await d.reload();
    await d.waitForSelector('.attachment-chips li');
    results.chipAfterReload = await d.$eval('.attachment-chips li strong', e => e.textContent);
    if (results.chipAfterReload !== 'sample.pdf') failures.push('chip-lost-after-reload');

    // 3. Send: the task snapshot marks the attachment; the chip is gone; the Library is unchanged.
    await d.fill('#chat-composer', '合成检查：请结合本次附件整理。');
    await d.click('.composer-bottom > button');
    let run;
    for (let i = 0; i < 40; i++) {
      const chat = await getJson(`/api/bots/${seed.meeting}/chat`);
      run = chat.tasks.find(t => t.prompt.startsWith('合成检查'));
      if (run && run.status === 'succeeded') break;
      await d.waitForTimeout(500);
    }
    const runFull = run ? await getJson(`/api/tasks/${run.taskId}`) : undefined;
    results.task = {
      status: run?.status,
      context: runFull?.libraryContext?.map(n => ({ title: n.title, attachment: n.attachment ?? false, chars: n.content.length })),
      snapshot: run?.librarySnapshot?.map(n => n.title),
    };
    await d.waitForFunction(() => document.querySelectorAll('.attachment-chips li').length === 0);
    results.chipsAfterSend = await d.$$eval('.attachment-chips li', els => els.length);
    results.libraryCountAfterSend = (await getJson(`/api/bots/${seed.meeting}/details`)).library.length;
    results.pendingAfterSend = (await getJson(`/api/bots/${seed.meeting}/attachments`)).attachments.length;
    const snapSel = `#task-message-${run?.taskId}-user .task-library-snapshot`;
    await d.click(`${snapSel} summary`);
    await d.waitForFunction(sel => {
      const text = document.querySelector(sel)?.textContent ?? '';
      return text.includes('sample.pdf') && !text.includes('正在读取…');
    }, snapSel);
    results.snapshotCard = await d.$eval(snapSel, e => e.textContent.slice(0, 200));
    await d.screenshot({ path: `${out}/attachment-snapshot-desktop-20261018.png` });

    if (results.task.status !== 'succeeded') failures.push('task-not-succeeded');
    const attachedNote = results.task.context?.find(n => n.title === 'sample.pdf');
    if (!attachedNote?.attachment || attachedNote.chars <= 0) failures.push('task-missing-attachment-context');
    if (results.chipsAfterSend !== 0 || results.pendingAfterSend !== 0) failures.push('attachment-not-consumed');
    if (results.libraryCountAfterSend !== 1) failures.push('send-changed-library-count');
    if (!results.snapshotCard.includes('本次附件') || !results.snapshotCard.includes('sample.pdf')) {
      failures.push('snapshot-card-missing-attachment');
    }

    // 4. 保存为资料 moves a chip into the Library; 移除 drops one.
    await d.setInputFiles('input[aria-label="选择要添加的资料文件"]', F + 'sample.docx');
    await d.waitForSelector('.attachment-chips li');
    await d.click('.attachment-chips li button:has-text("保存为资料")');
    await d.waitForFunction(() => document.querySelectorAll('.attachment-chips li').length === 0);
    await d.waitForFunction(() => (document.querySelector('.library-context-line')?.textContent ?? '').includes('sample.docx'));
    results.afterKeep = {
      line: await d.$eval('.library-context-line', e => e.textContent),
      library: (await getJson(`/api/bots/${seed.meeting}/details`)).library.map(n => n.title),
    };
    if (!results.afterKeep.library.includes('sample.docx')) failures.push('keep-did-not-add-to-library');

    await d.setInputFiles('input[aria-label="选择要添加的资料文件"]', F + 'sample.pdf');
    await d.waitForSelector('.attachment-chips li');
    await d.click('.attachment-chips li button:has-text("移除")');
    await d.waitForFunction(() => document.querySelectorAll('.attachment-chips li').length === 0);
    results.afterDiscard = {
      pending: (await getJson(`/api/bots/${seed.meeting}/attachments`)).attachments.length,
    };
    if (results.afterDiscard.pending !== 0) failures.push('discard-did-not-clear-pending');
  } finally {
    await dCtx.close();
  }

  const { ctx: mCtx, p: m } = await openPage({ width: 375, height: 812 });
  try {
    await m.goto(base);
    await m.locator('.mobile-menu').waitFor();
    await m.locator('.mobile-menu').click();
    const bot = m.locator('.bot-item[aria-label^="打开 会议助手"]');
    await bot.waitFor();
    await bot.click();
    await m.waitForSelector('input[aria-label="选择要添加的资料文件"]', { state: 'attached' });
    await m.setInputFiles('input[aria-label="选择要添加的资料文件"]', F + 'sample.pdf');
    await m.waitForSelector('.attachment-chips li');
    await m.waitForTimeout(300);
    await m.screenshot({ path: `${out}/attachment-chip-mobile-20261018.png` });
    results.mobile = {
      horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    };
    if (results.mobile.horizontalScroll) failures.push('mobile-horizontal-scroll');
  } finally {
    await mCtx.close();
  }
} finally {
  await browser.close();
}

if (errors.length) failures.push(`pageerror:${errors.length}`);
writeFileSync(`${out}/attachments-e2e-20261018.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
if (failures.length) process.exit(1);
