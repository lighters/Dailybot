import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
mkdirSync(out, { recursive: true });
const executablePath = process.env.DAILYBOT_E2E_CHROME || undefined;
const results = { errors: [] };

const AUDIT = `(() => {
  const parse = c => {
    const srgb = c.startsWith('color(srgb');
    const m = (c.match(/-?\\d+(\\.\\d+)?/g) ?? []).map(Number);
    const [r, g, b] = m.slice(0, 3).map(v => (srgb ? v : v / 255));
    return [r, g, b, m.length >= 4 ? m[3] : 1];
  };
  const channel = v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lum = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const bgOf = el => {
    for (let n = el; n; n = n.parentElement) {
      const p = parse(getComputedStyle(n).backgroundColor);
      if (p[3] === 1) return p;
    }
    return [1, 1, 1, 1];
  };
  const rows = [];
  for (const el of document.body.querySelectorAll('*')) {
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (!own) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.opacity === '0') continue;
    const fg = st.color;
    const bg = bgOf(el);
    const [a, b] = [lum(parse(fg)), lum(bg)].sort((x, y) => y - x);
    const ratio = (a + 0.05) / (b + 0.05);
    const px = parseFloat(st.fontSize);
    const bold = parseInt(st.fontWeight) >= 700;
    const large = px >= 24 || (bold && px >= 18.67);
    const cls = el.className && typeof el.className === 'string' ? el.className.split(' ')[0] : el.tagName.toLowerCase();
    const rounded = Math.round(ratio * 100) / 100;
    rows.push({ cls, text: el.textContent.trim().slice(0, 24), px, fg, bg: st.backgroundColor, ratio: rounded,
      pass: ratio >= (large ? 3 : 4.5) });
  }
  const small = rows.filter(r => r.px < 11);
  const watched = /page-card|result-save-action|step-duration|task-steps-last|failed-task|library-context/;
  return { texts: rows.length, failing: rows.filter(r => !r.pass), under11: small.length, under11List: small,
    samples: rows.filter(r => watched.test(r.cls)) };
})()`;

let browser;
try {
  browser = await chromium.launch({ executablePath });
  const openPage = async (viewport) => {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    p.on('pageerror', error => results.errors.push(error.message));
    await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    return p;
  };
  // Desktop
  const d = await openPage({ width: 1280, height: 720 });
  await d.goto(base);
  await d.waitForSelector('.bot-item');
  await d.click('.bot-item[aria-label^="打开 Daily"]');
  await d.waitForFunction(() => document.querySelectorAll('.failed-task-notice').length >= 3);
  await d.waitForTimeout(300);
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
  let sawLoading = false;
  let lineText = '';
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
  await d.waitForSelector('.failed-task-notice');
  results.f4.afterSwitchBackToDaily = await d.$eval('.library-context-line', (e) => e.textContent).catch(() => '');
  await d.click('.bot-item[aria-label^="打开 会议助手"]');
  await d.locator('.library-context-line', { hasText: '附带' }).waitFor();
  results.f4.backOnMeeting = await d.$eval('.library-context-line', (e) => e.textContent).catch(() => '');
  // F5: save the seeded structured candidate so PageCard renders and can be audited across desktop and mobile
  const workMsg = d.locator(`#task-message-${seed.tasks.work}-assistant`);
  await workMsg.getByRole('button', { name: '保存为成果', exact: true }).click();
  await workMsg.locator('.page-card').waitFor();
  await d.screenshot({ path: `${out}/f5-result-card-desktop-20261019.png` });
  results.auditResult = await d.evaluate(AUDIT);
  await d.click('.bot-item[aria-label^="打开 Daily"]');
  await d.waitForSelector('.failed-task-notice');
  results.auditFailed = await d.evaluate(AUDIT);
  // Running state: Faux answers after the host's 1 s delay, long enough to audit the status band above the input.
  await d.click('.bot-item[aria-label^="打开 会议助手"]');
  await d.locator('.library-context-line', { hasText: '附带' }).waitFor();
  await d.fill('#chat-composer', '合成运行态检查：把这句话原样整理成一条待办。');
  await d.click('.composer-bottom > button');
  await d.waitForSelector('.running-task-head', { timeout: 5000 });
  results.auditRunning = await d.evaluate(AUDIT);
  results.auditRunning.workingText = await d.$eval('.running-task-head', (e) => e.textContent);
  await d.screenshot({ path: `${out}/f5-running-desktop-20261019.png` });
  await d.waitForSelector('.running-task-head', { state: 'detached', timeout: 15000 });
  // F3 via API on the same server
  const statusRes = await fetch(`${base}/api/status`);
  assert.equal(statusRes.status, 200);
  results.f3 = await statusRes.json();
  // Mobile
  const m = await openPage({ width: 375, height: 812 });
  await m.goto(base);
  await m.waitForFunction(() => document.querySelectorAll('.failed-task-notice').length >= 3);
  await m.waitForTimeout(300);
  await m.screenshot({ path: `${out}/f1-saved-operations-mobile-20261019.png` });
  results.mobile = {
    horizontalScroll: await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    ...(await m.evaluate(AUDIT)),
  };
  await m.click('.mobile-menu');
  await m.click('.bot-item[aria-label^="打开 会议助手"]');
  await m.locator(`#task-message-${seed.tasks.work}-assistant .page-card`).waitFor();
  await m.waitForTimeout(300);
  await m.screenshot({ path: `${out}/f5-result-card-mobile-20261019.png` });
  results.mobileResult = await m.evaluate(AUDIT);

  assert(results.f1.length >= 3, 'Expected 3 failed-task notices on Daily');
  assert.equal(results.f2.sendDisabled, false, 'Ordinary 【】 text must be sendable');
  assert.equal(results.f2.templateStillBlocked, true, 'Template placeholder 【】 must remain blocked');
  assert.match(results.f4.lineText, /附带/, 'Expected library context line on 会议助手');
  assert.match(results.f4.backOnMeeting, /附带/, 'Expected library context line after switching back');
  assert.equal(results.f3.mode, 'simulation', 'Expected simulation mode in /api/status');
  assert.equal(results.mobile.horizontalScroll, false, 'No horizontal scroll on mobile');
  for (const key of ['auditResult', 'auditFailed', 'auditRunning', 'mobile', 'mobileResult']) {
    assert.equal(results[key].failing.length, 0, `${key} has contrast failures: ${JSON.stringify(results[key].failing)}`);
    assert.equal(results[key].under11, 0, `${key} has <11px text: ${JSON.stringify(results[key].under11List)}`);
  }
  assert.deepEqual(results.errors, [], 'No pageerror exceptions');
} finally {
  writeFileSync(`${out}/issue1-f1-f5-e2e-20261019.json`, JSON.stringify(results, null, 2));
  await browser?.close();
}
console.log(JSON.stringify(results, null, 1));
