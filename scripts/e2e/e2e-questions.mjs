import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-08 question card: answer it on desktop (mouse) and on a 375px phone (keyboard only), against a host seeded by
// seed-questions.mts. Accepts either [desktopSeed, outDir, phoneSeed] or [combinedSeed {desktop, phone}, outDir].
const rawSeed = JSON.parse(process.argv[2]);
const outDir = process.argv[3];
const rawPhone = process.argv[4];
const desktopSeed = rawSeed.desktop ?? rawSeed;
const phoneSeed = rawSeed.phone ?? (rawPhone ? JSON.parse(rawPhone) : undefined);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261020';

mkdirSync(outDir, { recursive: true });
const failures = [];
const report = { base, runs: [], failures };

/** Smallest font size and lowest text contrast inside the card, plus horizontal overflow of the page. */
async function measure(page, selector) {
  return page.evaluate(sel => {
    const parse = c => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => {
      const ch = v => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };
    const background = el => {
      for (let node = el; node; node = node.parentElement) {
        const bg = getComputedStyle(node).backgroundColor;
        const alpha = bg.startsWith('rgba') ? Number(bg.split(',')[3]) : 1;
        if (bg !== 'rgba(0, 0, 0, 0)' && alpha > 0.5) return parse(bg);
      }
      return [255, 255, 255];
    };
    const card = document.querySelector(sel);
    const ownText = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    const texts = card ? [...card.querySelectorAll('*')].filter(ownText) : [];
    let minFont = Infinity;
    let minContrast = Infinity;
    let worst = '';
    for (const el of texts) {
      const style = getComputedStyle(el);
      if (el.closest('button:disabled')) continue;
      minFont = Math.min(minFont, parseFloat(style.fontSize));
      const a = lum(parse(style.color));
      const b = lum(background(el));
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < minContrast) {
        minContrast = ratio;
        worst = el.textContent.trim().slice(0, 20);
      }
    }
    return {
      hScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      minFont,
      minContrast: Math.round(minContrast * 100) / 100,
      worst,
    };
  }, selector);
}

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
async function run({ name, seed, viewport, keyboard }) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
  try {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    const selector = `[id="task-message-${seed.taskId}-assistant"] .question-card`;
    const box = page.locator(selector);
    await page.waitForSelector(`${selector}.status-pending`);
    await box.scrollIntoViewIfNeeded();
    const pending = await measure(page, selector);
    await page.screenshot({ path: join(outDir, `question-card-pending-${name}-${stamp}.png`) });
    if (keyboard) {
      // Native radios: Space picks the first option, the arrow key moves to the next, Tab leaves the group.
      await box.locator('input[type="radio"]').first().focus();
      await page.keyboard.press('Space');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Tab');
      await page.keyboard.type('发布排期与风险');
      await page.keyboard.press('Tab');
      report.tabReachesSubmit = await page.evaluate(() => document.activeElement?.className === 'question-submit');
      const focusVisible = await page.evaluate(() => {
        const s = getComputedStyle(document.activeElement);
        return s.outlineStyle !== 'none' && s.outlineWidth !== '0px';
      });
      report.focusVisibleOnSubmit = focusVisible;
      if (!report.tabReachesSubmit) failures.push(`${name}-tab-did-not-reach-submit`);
      if (!report.focusVisibleOnSubmit) failures.push(`${name}-focus-not-visible-on-submit`);
      await page.keyboard.press('Enter');
    } else {
      await box.locator('.question-option', { hasText: '周三' }).click();
      await box.locator('.question-text').fill('发布排期与风险');
      await box.getByRole('button', { name: '提交回答' }).click();
    }
    await page.waitForSelector(`${selector}.status-answered`);
    // Wait for this card's own follow-up, not any reply already in the chat.
    let chat;
    let card;
    let followUp;
    for (let i = 0; i < 50 && followUp?.status !== 'succeeded'; i++) {
      if (i) await page.waitForTimeout(200);
      const res = await page.request.get(`${base}/api/bots/${seed.botId}/chat`);
      if (!res.ok()) throw new Error(`GET /api/bots/${seed.botId}/chat: ${res.status()}`);
      chat = await res.json();
      card = chat.questions.find(q => q.questionId === seed.questionId);
      followUp = card?.answerTaskId ? chat.tasks.find(t => t.taskId === card.answerTaskId) : undefined;
    }
    await page.waitForSelector(`[id="task-message-${card.answerTaskId}-assistant"]`);
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(outDir, `question-card-answered-${name}-${stamp}.png`) });
    const answered = await measure(page, selector);

    if (errors.length) failures.push(`${name}-pageerror:${errors.length}`);
    if (pending.hScroll > 0 || answered.hScroll > 0) failures.push(`${name}-horizontal-scroll`);
    if (pending.minFont < 11 || answered.minFont < 11) failures.push(`${name}-min-font-below-11`);
    if (pending.minContrast < 4.5 || answered.minContrast < 4.5) failures.push(`${name}-contrast-below-4.5`);
    if (card?.status !== 'answered') failures.push(`${name}-card-not-answered`);
    if (card?.answers?.date !== '周三' || card?.answers?.goal !== '发布排期与风险') failures.push(`${name}-answers-mismatch`);
    if (followUp?.status !== 'succeeded' || followUp?.userAnswers?.items?.length !== 2) {
      failures.push(`${name}-followup-incomplete`);
    }

    report.runs.push({
      name,
      viewport,
      keyboard,
      errors,
      pending,
      answered,
      card: { status: card.status, revision: card.revision, answers: card.answers },
      followUp: { prompt: followUp?.prompt, status: followUp?.status, userAnswers: followUp?.userAnswers },
    });
  } finally {
    await ctx.close();
  }
}

try {
  await run({ name: 'desktop', seed: desktopSeed, viewport: { width: 1280, height: 720 }, keyboard: false });
  if (!phoneSeed) {
    failures.push('missing-phone-seed');
  } else {
    await run({ name: 'phone', seed: phoneSeed, viewport: { width: 375, height: 812 }, keyboard: true });
  }
} finally {
  await browser.close();
}

writeFileSync(join(outDir, `question-card-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
if (failures.length) process.exit(1);
