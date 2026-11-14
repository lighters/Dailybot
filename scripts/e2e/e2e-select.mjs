import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';

mkdirSync(out, { recursive: true });
const errors = [];
const failures = [];
const results = { errors, failures };

async function apiJson(path, init) {
  const res = await fetch(`${base}${path}`, init);
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path}: ${res.status}`);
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
  // Three notes on the research Bot through the API.
  const marker = Math.random().toString(36).slice(2, 6);
  for (const i of [1, 2, 3]) {
    await apiJson(`/api/bots/${seed.research}/library`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: `合成资料 ${i}`, content: `第 ${i} 篇的内容`, requestId: `sel-${marker}-${i}` }),
    });
  }

  const { ctx: dCtx, p: d } = await openPage({ width: 1280, height: 720 });
  try {
    await d.goto(base);
    await d.waitForSelector('.bot-item');
    await d.click('.bot-item[aria-label^="打开 研究助手"]');
    await d.waitForSelector('.library-context-line');
    await d.waitForFunction(() => /附带 3 篇/.test(document.querySelector('.library-context-line')?.textContent ?? ''));
    results.before = await d.$eval('.library-context-line', e => e.textContent);

    await d.click('.library-context-adjust');
    await d.waitForSelector('.library-chooser');
    results.chooser = {
      heading: await d.$eval('.library-chooser-heading', e => e.textContent),
      rows: await d.$$eval('.library-chooser li', els => els.map(e => e.textContent)),
    };
    await d.screenshot({ path: `${out}/library-chooser-desktop-20261018.png` });
    if (results.chooser.rows.length < 3) failures.push('chooser-missing-rows');

    // Uncheck 合成资料 2, then send.
    await d.click('.library-chooser li:has-text("合成资料 2") input');
    await d.waitForFunction(() => /附带 2 篇/.test(document.querySelector('.library-context-line')?.textContent ?? ''));
    results.afterUncheck = await d.$eval('.library-context-line', e => e.textContent);
    if (results.afterUncheck.includes('合成资料 2')) failures.push('uncheck-kept-note2');

    await d.click('.library-chooser-heading button');
    await d.fill('#chat-composer', `合成检查 ${marker}：只用两篇资料。`);
    await d.click('.composer-bottom > button');
    let run;
    for (let i = 0; i < 40; i++) {
      const chat = await apiJson(`/api/bots/${seed.research}/chat`);
      run = chat.tasks.find(t => t.prompt.startsWith(`合成检查 ${marker}`));
      if (run && run.status === 'succeeded') break;
      await d.waitForTimeout(500);
    }
    const runFull = run ? await apiJson(`/api/tasks/${run.taskId}`) : undefined;
    results.task = {
      status: run?.status,
      context: runFull?.libraryContext?.map(n => n.title),
      snapshot: run?.librarySnapshot?.map(n => n.title),
    };
    if (results.task.status !== 'succeeded') failures.push('task-not-succeeded');
    const ctxSet = new Set(results.task.context ?? []);
    if (!ctxSet.has('合成资料 1') || !ctxSet.has('合成资料 3') || ctxSet.has('合成资料 2')) {
      failures.push('task-context-selection-mismatch');
    }

    await d.waitForFunction(() => /附带 3 篇/.test(document.querySelector('.library-context-line')?.textContent ?? ''));
    results.afterSend = await d.$eval('.library-context-line', e => e.textContent);

    // None at all.
    await d.click('.library-context-adjust');
    await d.waitForSelector('.library-chooser');
    for (const n of [1, 2, 3]) {
      const box = await d.$(`.library-chooser li:has-text("合成资料 ${n}") input`);
      if (box && await box.isChecked()) await box.click();
    }
    await d.waitForFunction(() => /这次不附带资料/.test(document.querySelector('.library-context-line')?.textContent ?? ''));
    results.none = await d.$eval('.library-context-line', e => e.textContent);
    await d.screenshot({ path: `${out}/library-chooser-none-desktop-20261018.png` });
  } finally {
    await dCtx.close();
  }

  const { ctx: mCtx, p: m } = await openPage({ width: 375, height: 812 });
  try {
    await m.goto(base);
    await m.locator('.mobile-menu').waitFor();
    await m.locator('.mobile-menu').click();
    const bot = m.locator('.bot-item[aria-label^="打开 研究助手"]');
    await bot.waitFor();
    await bot.click();
    await m.waitForSelector('.library-context-adjust');
    await m.click('.library-context-adjust');
    await m.waitForSelector('.library-chooser');
    await m.waitForTimeout(200);
    await m.screenshot({ path: `${out}/library-chooser-mobile-20261018.png` });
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
writeFileSync(`${out}/library-selection-e2e-20261018.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
if (failures.length) process.exit(1);
