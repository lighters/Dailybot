import { createRequire } from 'node:module';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
import { writeFileSync } from 'node:fs';

// Computed styles of every rendered element in 12 page states, for proving that a stylesheet refactor changes
// nothing: run before and after on the same seed and compare the two files. States need no model run, so the dump
// does not depend on timing. Usage: node style-dump.mjs <seed JSON> <out file>
const seed = JSON.parse(process.argv[2]);
const outFile = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const DUMP = `(() => [...document.body.querySelectorAll('*')]
  .filter(el => { const r = el.getBoundingClientRect(); return r.width && r.height; })
  .map(el => {
    const st = getComputedStyle(el);
    const cls = typeof el.className === 'string' ? el.className : '';
    return [el.tagName.toLowerCase(), cls, st.color, st.fontSize, st.backgroundColor, st.fontWeight, st.letterSpacing,
      st.borderTopColor, st.padding, st.maxHeight, st.overflowY, st.display].join('|');
  }))()`;
const dumps = {};
async function page(viewport, colorScheme = 'light') {
  // Reduced motion turns transitions off, so a switch caught mid-fade does not read as a difference.
  const ctx = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const p = await ctx.newPage();
  await p.addInitScript(main => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', main);
  }, seed.main);
  await p.goto(base);
  await p.waitForSelector('.bot-item');
  await p.waitForTimeout(500);
  return p;
}
const settle = p => p.waitForTimeout(400);
for (const scheme of ['light', 'dark']) {
  const d = await page({ width: 1280, height: 720 }, scheme);
  dumps[`daily-${scheme}`] = await d.evaluate(DUMP);
  await d.click('.bot-item[aria-label^="打开 会议助手"]');
  await d.waitForSelector('.deliverable-card');
  await settle(d);
  dumps[`result-${scheme}`] = await d.evaluate(DUMP);
  await d.click('.bot-heading');
  await settle(d);
  dumps[`assistant-${scheme}`] = await d.evaluate(DUMP);
  if (scheme === 'dark') {
    await d.context().close();
    continue;
  }
  await d.click('.panel-group-heading:has(h3:has-text("资料")) .panel-more');
  await settle(d);
  await d.click('.library-row >> nth=0');
  await settle(d);
  dumps.libraryNote = await d.evaluate(DUMP);
  await d.click('.rail-results');
  await settle(d);
  dumps.results = await d.evaluate(DUMP);
  await d.goto(`${base}/#settings/general`);
  await d.waitForSelector('.settings-dialog');
  await settle(d);
  dumps.settings = await d.evaluate(DUMP);
  await d.goto(`${base}/#settings/usage`);
  await settle(d);
  dumps.usage = await d.evaluate(DUMP);
  await d.context().close();
}
const m = await page({ width: 375, height: 812 });
dumps.mobile = await m.evaluate(DUMP);
await m.click('.mobile-menu');
await m.click('.bot-item[aria-label^="打开 会议助手"]');
await m.waitForSelector('.deliverable-card');
await settle(m);
dumps.mobileResult = await m.evaluate(DUMP);
await m.click('.bot-heading');
await settle(m);
dumps.mobileDetails = await m.evaluate(DUMP);
writeFileSync(outFile, JSON.stringify(dumps));
console.log(Object.entries(dumps).map(([k, v]) => `${k}:${v.length}`).join(' '));
await browser.close();
