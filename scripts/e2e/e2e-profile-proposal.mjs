import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R4-06: the seeded role change card (seed-profile-proposal.mts) shows the reason and the role line by line, and the
// role changes only after 更新职责; the assistant's details then show the new role.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const bot = async () => (await (await fetch(`${base}/api/bots`)).json()).bots.find(b => b.botId === seed.botId);
async function open(width, height) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(id => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', id);
  }, seed.botId);
  await page.goto(base);
  const card = page.locator('.proposal-card:has-text("职责修改提议")');
  await card.waitFor();
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  return { page, card, errors };
}
for (const [name, width, height] of [['desktop', 1280, 720], ['wide', 1920, 1080], ['phone', 375, 812]]) {
  const { page, card, errors } = await open(width, height);
  const text = await card.innerText();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const smallest = await card.evaluate(el => Math.min(...[...el.querySelectorAll('*')]
    .filter(node => node.childNodes.length && [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim()))
    .map(node => parseFloat(getComputedStyle(node).fontSize))));
  await page.screenshot({ path: `${out}/profile-card-${name}.png` });
  results[name] = { text, overflow, smallest, errors };
  // The reply only points at the card, so there is nothing to save as a result under it.
  const saveActions = await page.locator('.result-save-action').count();
  const removed = await card.locator('.proposal-diff-line.removed').allInnerTexts();
  results[name].removed = removed;
  results[name].saveActions = saveActions;
  const ok = saveActions === 0 && removed.some(line => line.includes('附上全部会议记录原文'))
    && text.includes('原因：你要求周报先写结论') && text.includes('周报先写一段结论，再列细节') && text.includes('更新职责')
    && overflow <= 0 && smallest >= 11 && !errors.length;
  if (!ok) failures.push(name);
}
// 待处理 lists the card as 修改职责; its row opens the chat with the card.
{
  const { page, errors } = await open(1280, 720);
  await page.locator('.rail-pending').click();
  await page.waitForSelector('.pending-panel');
  await page.waitForTimeout(300);
  results.pendingRows = await page.locator('.pending-panel').innerText();
  await page.screenshot({ path: `${out}/profile-pending-desktop.png` });
  await page.locator('.pending-panel .result-open', { hasText: '修改「周报助手（合成）」的职责' }).click();
  await page.locator('.proposal-card:has-text("职责修改提议")').waitFor();
  if (!results.pendingRows.includes('修改职责') || errors.length) failures.push('pending');
}
// Keyboard: the diff and the confirm button are reachable and the confirm shows a focus ring.
const { page, card, errors } = await open(1280, 720);
results.before = (await bot()).purpose;
await card.locator('.proposal-diff').focus();
await page.keyboard.press('Tab');
results.focused = await page.evaluate(() => document.activeElement?.textContent);
results.focusRing = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== 'none'
  || getComputedStyle(document.activeElement).boxShadow !== 'none');
await page.screenshot({ path: `${out}/profile-card-focus-desktop.png` });
await page.keyboard.press('Enter');
await card.locator('.proposal-result').waitFor();
results.result = await card.locator('.proposal-result').innerText();
results.noteAfter = await card.locator('.proposal-diff-note').innerText();
const after = await bot();
results.after = { purpose: after.purpose, profileVersion: after.profileVersion };
await page.screenshot({ path: `${out}/profile-card-confirmed-desktop.png` });
// The assistant's details (its name in the header) show the role the card wrote.
await page.locator('.chat-header .bot-heading').click();
await page.locator('.side-panel').waitFor();
await page.waitForTimeout(400);
results.details = await page.locator('.side-panel').innerText();
await page.screenshot({ path: `${out}/profile-details-desktop.png` });
results.errors = errors;
if (results.focused !== '更新职责' || !results.focusRing || !results.result.includes('已更新职责（第 2 版）')
  || results.noteAfter !== '与原来的职责相比'
  || !after.purpose.includes('周报先写一段结论') || after.profileVersion !== 2 || !results.details.includes('周报先写一段结论')
  || errors.length) failures.push('confirm');
await browser.close();
writeFileSync(`${out}/profile-proposal-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ failures, result: results.result, after: results.after, focused: results.focused }));
if (failures.length) process.exit(1);
