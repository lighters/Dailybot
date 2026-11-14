import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-19: the plan form's "新邮件到达时" option, the plan rows that wait for mail, 试一下, and the no-folder state
// (seed: seed-mail-trigger.mts). The seeded mailbox cannot be reached, so 试一下's answer is a synthetic API reply
// intercepted in the page: it proves the rendering, not a real match.
const out = process.argv[2];
if (!out) {
  console.error('用法：e2e-mail-trigger.mjs <outDir>');
  process.exit(2);
}
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4410';
const DRY_RUN = { checked: 20, matches: [{ from: 'wang@example.com', subject: '周会纪要', date: '' }] };
const results = {};
const failures = [];
const viewports = [
  ['desktop', { width: 1280, height: 800 }],
  ['wide', { width: 1920, height: 1080 }],
  ['phone', { width: 375, height: 812 }],
];

async function openAssistant(page, name, phone) {
  if (phone) await page.click('.mobile-menu');
  await page.click(`.bot-item[aria-label^="打开 ${name}"]`);
  await page.click('.bot-heading');
}

const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
try {
  for (const [name, viewport] of viewports) {
    const context = await browser.newContext({ viewport });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
      // Synthetic dry-run projection only: seeded IMAP host 127.0.0.1:1 is intentionally unreachable.
      await page.route('**/dry-run', route => route.fulfill({ json: DRY_RUN }));
      await page.goto(base);
      await openAssistant(page, '会议助手', name === 'phone');
      const row = page.locator('.panel-row', {
        has: page.locator('button.panel-row-main'),
      }).filter({
        has: page.getByRole('button', { name: '删除计划“会议纪要”', exact: true }),
      });
      await row.waitFor();
      const rows = await page.locator('.panel-row-main').allTextContents();
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${out}/mail-trigger-rows-${name}.png` });

      // A new mail plan: folders, filters, the caption and the save button.
      await page.click('button[aria-label="添加计划"]');
      const form = page.locator('.details-form');
      await form.locator('label:has-text("执行计划") select').selectOption('mail');
      const folder = form.locator('label:has-text("邮箱文件夹") select');
      await folder.locator('option[value="INBOX"]').waitFor({ state: 'attached' });
      const folders = await folder.locator('option').allTextContents();
      await folder.selectOption('INBOX');
      const recipient = form.locator('label:has-text("收件人地址") input');
      await recipient.fill('+minutes');
      await form.locator('label:has-text("主题包含") input').fill('纪要');
      const preview = await form.locator('.routine-preview').count();
      const timeField = await form.locator('label:has-text("执行时间")').count();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await recipient.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${out}/mail-trigger-editor-${name}.png` });
      await form.locator('button.details-primary').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${out}/mail-trigger-editor-save-${name}.png` });

      // The saved plan: 试一下 in the run-now slot, its answer, and disabled while the conditions are edited.
      await page.click('button[aria-label="返回详情"]');
      await row.locator('.panel-row-main').click();
      const actions = await page.locator('.routine-last-run-actions button').allTextContents();
      const mode = await page.locator('.details-form label:has-text("执行计划") select').inputValue();
      const tryButton = page.locator('.routine-last-run-actions button', { hasText: '试一下' });
      await tryButton.click();
      const answer = page.locator('p[role="status"]', { hasText: '试一下' });
      await answer.waitFor();
      const answerText = await answer.textContent();
      await page.screenshot({ path: `${out}/mail-trigger-dry-run-${name}.png` });
      await page.locator('.details-form label:has-text("收件人地址") input').fill('+notes');
      const disabledWhileEdited = await tryButton.isDisabled();
      const unsavedNote = await page.locator('.details-caption', { hasText: '条件已修改' }).count();
      await page.click('button[aria-label="返回详情"]');

      // An assistant with no folder granted: the form says where to grant one, with no second way into 连接.
      await page.goto(base);
      await openAssistant(page, '研究助手', name === 'phone');
      await page.click('button[aria-label="添加计划"]');
      await page.locator('.details-form label:has-text("执行计划") select').selectOption('mail');
      const note = page.locator('.details-form .details-caption', { hasText: '先在助手详情的“连接”里' });
      await note.waitFor();
      const saveDisabled = await page.locator('.details-form button.details-primary').isDisabled();
      const linksToConnections = await page.locator('.details-form button', { hasText: '连接' }).count();
      await note.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${out}/mail-trigger-no-folder-${name}.png` });

      results[name] = {
        rows, folders, preview, timeField, overflow, actions, mode, answerText, disabledWhileEdited, unsavedNote,
        saveDisabled, linksToConnections, errors,
      };
      const ok = rows.some(text => text.includes('等邮件：收件箱 · 收件人 +minutes'))
        && rows.some(text => text.includes('已不再授权'))
        && rows.some(text => text.includes('工作日 · 09:30'))
        && folders.includes('收件箱') && preview === 0 && timeField === 0 && overflow <= 0
        && actions.includes('试一下') && !actions.includes('现在运行一次') && mode === 'mail'
        && answerText?.endsWith('（只是试一下，没有运行）') && disabledWhileEdited && unsavedNote === 1
        && saveDisabled && linksToConnections === 0 && errors.length === 0;
      if (!ok) failures.push(name);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  writeFileSync(`${out}/mail-trigger-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
}
console.log(JSON.stringify({ results, failures }));
if (failures.length) process.exit(1);
