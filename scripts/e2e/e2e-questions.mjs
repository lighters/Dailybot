import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-08 question card: answer it on desktop (mouse) and on a 375px phone (keyboard only), against a host seeded by
// seed-questions.mts. Usage: node e2e-questions.mjs '<seed json>' <out dir> [<second seed json> for the phone run]
const [desktopSeed, outDir, phoneSeed] = [JSON.parse(process.argv[2]), process.argv[3], process.argv[4]];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const stamp = '20261020';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const report = { base, runs: [] };

/** Smallest font size and lowest text contrast inside the card, plus horizontal overflow of the page. */
async function measure(page, selector) {
  return page.evaluate(selector => {
    const parse = c => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => {
      const ch = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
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
    const card = document.querySelector(selector);
    const ownText = el => [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    const texts = card ? [...card.querySelectorAll('*')].filter(ownText) : [];
    let minFont = Infinity; let minContrast = Infinity; let worst = '';
    for (const el of texts) {
      const style = getComputedStyle(el);
      if (el.closest('button:disabled')) continue;
      minFont = Math.min(minFont, parseFloat(style.fontSize));
      const a = lum(parse(style.color)); const b = lum(background(el));
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < minContrast) { minContrast = ratio; worst = el.textContent.trim().slice(0, 20); }
    }
    return {
      hScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      minFont, minContrast: Math.round(minContrast * 100) / 100, worst,
    };
  }, selector);
}

async function run({ name, seed, viewport, keyboard }) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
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
    const focusVisible = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== 'none');
    report.focusVisibleOnSubmit = focusVisible;
    await page.keyboard.press('Enter');
  } else {
    await box.locator('.question-option', { hasText: '周三' }).click();
    await box.locator('.question-text').fill('发布排期与风险');
    await box.getByRole('button', { name: '提交回答' }).click();
  }
  await page.waitForSelector(`${selector}.status-answered`);
  // Wait for this card's own follow-up, not any reply already in the chat.
  let chat; let card; let followUp;
  for (let i = 0; i < 50 && followUp?.status !== 'succeeded'; i++) {
    if (i) await page.waitForTimeout(200);
    chat = await (await page.request.get(`${base}/api/bots/${seed.botId}/chat`)).json();
    card = chat.questions.find(q => q.questionId === seed.questionId);
    followUp = chat.tasks.find(t => t.taskId === card.answerTaskId);
  }
  await page.waitForSelector(`[id="task-message-${card.answerTaskId}-assistant"]`);
  await box.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(outDir, `question-card-answered-${name}-${stamp}.png`) });
  const answered = await measure(page, selector);
  report.runs.push({
    name, viewport, keyboard, errors, pending, answered,
    card: { status: card.status, revision: card.revision, answers: card.answers },
    followUp: { prompt: followUp?.prompt, status: followUp?.status, userAnswers: followUp?.userAnswers },
  });
  await ctx.close();
}

await run({ name: 'desktop', seed: desktopSeed, viewport: { width: 1280, height: 720 }, keyboard: false });
if (phoneSeed) {
  await run({ name: 'phone', seed: JSON.parse(phoneSeed), viewport: { width: 375, height: 812 }, keyboard: true });
}
await browser.close();
writeFileSync(join(outDir, `question-card-e2e-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
