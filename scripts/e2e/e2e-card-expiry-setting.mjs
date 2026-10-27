import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R4-08 Settings → 电脑 → 无人在场时的确认时限: default 1 天; typing a number and leaving with the keyboard saves it, a
// reload shows it again, a value past 7 days is refused in the row. Usage: node e2e-card-expiry-setting.mjs <out dir>.
const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
const saved = async () => (await (await fetch(`${base}/api/computer`)).json()).unattendedApprovalMinutes;
const check = (name, ok) => {
  if (!ok) failures.push(name);
};
const amount = page => page.getByLabel('无人在场时的确认时限（数值）');
const unit = page => page.getByLabel('无人在场时的确认时限（单位）');
async function open(width, height) {
  const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(`${base}/#settings/computer`);
  await amount(page).waitFor();
  await page.waitForTimeout(300);
  return { page, errors };
}
// The host name is this Mac's real name; screenshots kept as evidence cover it.
const hostName = page => page.locator('.settings-row:has(strong:text-is("你的电脑")) small');
const view = async page => ({ amount: await amount(page).inputValue(), unit: await unit(page).inputValue() });

{
  const { page, errors } = await open(1280, 720);
  results.initial = { ...(await view(page)), saved: await saved() };
  check('default', results.initial.amount === '1' && results.initial.unit === 'day' && results.initial.saved === 1440);
  // Type 2, Tab to the unit (still editing, nothing sent), pick 小时, Tab away.
  await amount(page).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('2');
  await page.keyboard.press('Tab');
  results.focusOnUnit = await unit(page).evaluate(el => el === document.activeElement);
  results.savedWhileEditing = await saved();
  check('tab to unit', results.focusOnUnit && results.savedWhileEditing === 1440);
  await unit(page).selectOption('hour');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
  results.afterSave = await saved();
  check('saved 2 hours', results.afterSave === 120);
  await page.reload();
  await amount(page).waitFor();
  await page.waitForTimeout(300);
  results.afterReload = await view(page);
  check('reload', results.afterReload.amount === '2' && results.afterReload.unit === 'hour');
  // 8 天 is past the limit: the row says so and nothing is sent.
  await amount(page).fill('8');
  await unit(page).selectOption('day');
  await page.waitForTimeout(300);
  results.invalidMessage = await page.getByRole('alert').allInnerTexts();
  results.afterInvalid = await saved();
  check('invalid', results.invalidMessage.includes('请填写 10 分钟到 7 天之间的整数时长，未保存') && results.afterInvalid === 120);
  await page.locator('.settings-card:has-text("无人在场时的确认时限")')
    .screenshot({ path: `${out}/card-expiry-invalid-1280.png`, mask: [hostName(page)] });
  await amount(page).fill('1');
  await page.locator('#settings-section-title').click();
  await page.waitForTimeout(300);
  results.afterFix = { saved: await saved(), alerts: await page.getByRole('alert').count() };
  check('fixed', results.afterFix.saved === 1440 && results.afterFix.alerts === 0);
  results.errors1280 = errors;
  check('errors 1280', errors.length === 0);
}
for (const [name, width, height] of [['1280', 1280, 720], ['1920', 1920, 1080], ['375', 375, 812]]) {
  const { page, errors } = await open(width, height);
  const row = page.locator('.settings-row:has-text("无人在场时的确认时限")');
  await row.scrollIntoViewIfNeeded();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const smallest = await row.evaluate(el => Math.min(...[el, ...el.querySelectorAll('*')]
    .filter(node => [...node.childNodes].some(child => child.nodeType === 3 && child.textContent.trim()))
    .map(node => parseFloat(getComputedStyle(node).fontSize))));
  const box = await row.boundingBox();
  await page.screenshot({ path: `${out}/card-expiry-setting-${name}.png`, mask: [hostName(page)] });
  results[name] = { overflow, smallest, rowWidth: box?.width, errors };
  check(name, overflow <= 0 && smallest >= 11 && errors.length === 0);
}
await browser.close();
results.failures = failures;
writeFileSync(`${out}/card-expiry-setting-e2e.json`, `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
process.exit(failures.length ? 1 : 0);
