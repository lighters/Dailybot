import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
async function page(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  return p;
}
const AUDIT = `(() => {
  const channel = v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lum = c => {
    const [r, g, b] = c.match(/\\d+(\\.\\d+)?/g).map(Number).slice(0, 3).map(v => channel(v / 255));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const alpha = c => { const m = c.match(/\\d+(\\.\\d+)?/g); return m && m.length >= 4 ? Number(m[3]) : 1; };
  const bgOf = el => {
    for (let n = el; n; n = n.parentElement) {
      const c = getComputedStyle(n).backgroundColor;
      if (alpha(c) === 1 && c !== 'rgba(0, 0, 0, 0)') return c;
    }
    return 'rgb(255, 255, 255)';
  };
  const rows = [];
  for (const el of document.body.querySelectorAll('*')) {
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (!own) continue; const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
    const st = getComputedStyle(el); if (st.visibility === 'hidden' || st.opacity === '0') continue;
    const fg = st.color, bg = bgOf(el); const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x); const ratio = (a + 0.05) / (b + 0.05);
    const px = parseFloat(st.fontSize); const bold = parseInt(st.fontWeight) >= 700; const large = px >= 24 || (bold && px >= 18.67);
    const cls = el.className && typeof el.className === 'string' ? el.className.split(' ')[0] : el.tagName.toLowerCase();
    const rounded = Math.round(ratio * 100) / 100;
    rows.push({ cls, text: el.textContent.trim().slice(0, 24), px, fg, bg, ratio: rounded, pass: ratio >= (large ? 3 : 4.5) });
  }
  const small = rows.filter(r => r.px < 11);
  const watched = /deliverable-status|step-duration|task-steps-last|failed-task|library-context/;
  const samples = rows.filter(r => watched.test(r.cls));
  return { texts: rows.length, failing: rows.filter(r => !r.pass), under11: small.length, under11List: small, samples };
})()`;
// Desktop
const d = await page({ width: 1280, height: 720 });
await d.goto(base);
await d.waitForSelector('.bot-item');
await d.click(`.bot-item[aria-label^="打开 Daily"]`);
await d.waitForSelector('.failed-task-notice');
await d.waitForTimeout(600);
await d.screenshot({ path: `${out}/f1-saved-operations-desktop-20261019.png` });
results.f1 = await d.$$eval('.failed-task-notice', (els) =>
  els.map((e) => ({ text: e.textContent, buttons: [...e.querySelectorAll('button')].map((b) => b.textContent) })),
);
// F2: ordinary 【】 text can be sent
await d.fill('#chat-composer', '请总结【项目周报】里的三个重点');
await d.waitForTimeout(200);
results.f2 = {
  sendDisabled: await d.$eval('.composer-bottom > button', (b) => b.disabled),
  hint: await d.$$eval('.composer-hint', (els) => els.map((e) => e.textContent)),
};
await d.fill('#chat-composer', '把下面的会议记录整理成待办。\n\n【粘贴会议记录】');
await d.waitForTimeout(200);
results.f2.templateStillBlocked = await d.$eval('.composer-bottom > button', (b) => b.disabled);
await d.fill('#chat-composer', '');
// F4: switching shows loading then the material line
await d.click('.bot-item[aria-label^="打开 会议助手"]');
const t0 = Date.now();
let sawLoading = false,
  lineText = '';
for (let i = 0; i < 100; i++) {
  const t = await d.$eval('.library-context-line', (e) => e.textContent).catch(() => '');
  if (/正在读取/.test(t)) sawLoading = true;
  if (/附带/.test(t)) {
    lineText = t;
    break;
  }
  await d.waitForTimeout(20);
}
results.f4 = { sawLoading, lineText, msUntilPreview: Date.now() - t0 };
await d.click('.bot-item[aria-label^="打开 Daily"]');
await d.waitForTimeout(300);
results.f4.afterSwitchBackToDaily = await d.$eval('.library-context-line', (e) => e.textContent).catch(() => '');
await d.click('.bot-item[aria-label^="打开 会议助手"]');
await d.waitForTimeout(500);
results.f4.backOnMeeting = await d.$eval('.library-context-line', (e) => e.textContent).catch(() => '');
await d.waitForSelector('.deliverable-card');
await d.screenshot({ path: `${out}/f5-result-card-desktop-20261019.png` });
results.auditResult = await d.evaluate(AUDIT);
await d.click('.bot-item[aria-label^="打开 Daily"]');
await d.waitForTimeout(400);
results.auditFailed = await d.evaluate(AUDIT);
// Running state: Faux answers after the host's 1 s delay, long enough to audit the status band above the input.
await d.click('.bot-item[aria-label^="打开 会议助手"]');
await d.waitForTimeout(300);
await d.fill('#chat-composer', '合成运行态检查：把这句话原样整理成一条待办。');
await d.click('.composer-bottom > button');
await d.waitForSelector('.running-task-head', { timeout: 5000 });
results.auditRunning = await d.evaluate(AUDIT);
results.auditRunning.workingText = await d.$eval('.running-task-head', (e) => e.textContent);
await d.screenshot({ path: `${out}/f5-running-desktop-20261019.png` });
await d.waitForSelector('.running-task-head', { state: 'detached', timeout: 15000 });
// F3 via API on the same server
results.f3 = await (await fetch(`${base}/api/status`)).json();
// Mobile
const m = await page({ width: 375, height: 812 });
await m.goto(base);
await m.waitForSelector('.failed-task-notice');
await m.waitForTimeout(500);
await m.screenshot({ path: `${out}/f1-saved-operations-mobile-20261019.png` });
results.mobile = {
  horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
  ...(await m.evaluate(AUDIT)),
};
await m.click('.mobile-menu');
await m.click('.bot-item[aria-label^="打开 会议助手"]');
await m.waitForSelector('.deliverable-card');
await m.waitForTimeout(400);
await m.screenshot({ path: `${out}/f5-result-card-mobile-20261019.png` });
results.mobileResult = await m.evaluate(AUDIT);
writeFileSync(`${out}/issue1-f1-f5-e2e-20261019.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
