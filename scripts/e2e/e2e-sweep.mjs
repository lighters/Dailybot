import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';
// A visual sweep of the real app on a seeded isolated host (seed.mts): every main surface at desktop and phone width,
// with the checks a unit test cannot make. Unit tests missed an unstyled native file input after a chunk split.
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const viewports = { desktop: { width: 1280, height: 720 }, phone: { width: 375, height: 812 } };
const MIN_FONT_PX = 11;

async function inspect(p) {
  return p.evaluate((minFont) => {
    const visible = (e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
    };
    const small = [...document.querySelectorAll('body *')]
      .filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && visible(e))
      .filter((e) => parseFloat(getComputedStyle(e).fontSize) < minFont)
      .map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}`);
    return {
      horizontalScroll: document.documentElement.scrollWidth > window.innerWidth,
      smallText: [...new Set(small)],
      visibleFileInputs: [...document.querySelectorAll('input[type=file]')].filter(visible).length,
    };
  }, MIN_FONT_PX);
}

const results = {};
for (const [name, viewport] of Object.entries(viewports)) {
  // DAILYBOT_E2E_COLOR_SCHEME=dark repeats the sweep in dark mode; the gate itself runs light.
  const colorScheme = process.env.DAILYBOT_E2E_COLOR_SCHEME === 'dark' ? 'dark' : 'light';
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme });
  const p = await ctx.newPage();
  const errors = [];
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await p.goto(base);
  await p.waitForSelector('.bot-item', { state: 'attached' });
  await p.waitForTimeout(500);
  const shot = async (state) => {
    await p.waitForTimeout(400);
    await p.screenshot({ path: `${out}/sweep-${state}-${name}.png` });
    results[`${state}-${name}`] = await inspect(p);
  };
  await shot('chat');
  // Design.md 入口清单: the assistant page opens from the name, 成果 from the rail (inside the phone drawer).
  const entries = [['详情', ['.bot-heading']], ['成果', name === 'phone' ? ['.mobile-menu', '.rail-results'] : ['.rail-results']]];
  for (const [entry, opens] of entries) {
    for (const selector of opens) await p.click(selector);
    await shot(`entry-${entry}`);
    await p.goto(base);
    await p.waitForSelector('.bot-item', { state: 'attached' });
  }
  for (const section of ['general', 'skills', 'computer', 'connections', 'permissions', 'notifications', 'usage', 'updates']) {
    await p.goto(`${base}/#settings/${section}`);
    await p.waitForSelector('[role=dialog]');
    await shot(`settings-${section}`);
  }
  await p.goto(base);
  await p.waitForSelector('.bot-item', { state: 'attached' });
  if (name === 'desktop') {
    await p.click('.sidebar [aria-label*="展开"]').catch(() => {});
    await shot('rail');
  } else {
    await p.click('.mobile-menu');
    await shot('menu');
  }
  results[`errors-${name}`] = errors;
  await ctx.close();
}
writeFileSync(`${out}/sweep-20261021.json`, JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 1));
await browser.close();
