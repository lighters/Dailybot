import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R2-19 from chat: "…的邮件一到，就整理成纪要" gives a confirmation card naming 新邮件到达时 · 文件夹 · 条件; confirming
// saves the plan, and a card whose folder was revoked before confirming fails with where to grant it.
// Seeds: seed.mts + seed-mail-trigger.mts in one data directory (Faux model, no mailbox is reached).
const seedArg = process.argv[2];
const out = process.argv[3];
if (!seedArg || !out) {
  console.error('用法：e2e-mail-plan-chat.mjs <seedJSON> <outDir>');
  process.exit(2);
}
const seed = JSON.parse(seedArg);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4412';
const ASK = '以后发到我邮箱 +minutes 的邮件一到，就整理成纪要';
const ASK_REVOKED = '以后发到我邮箱 +notes 的邮件一到，就整理成待办';
const results = {};
const failures = [];
const viewports = [['desktop', { width: 1280, height: 800 }], ['phone', { width: 375, height: 812 }]];
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });

async function open(viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(meeting => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', meeting);
  }, seed.meeting);
  await page.goto(base);
  await page.waitForSelector('#chat-composer');
  return { context, page, errors };
}

async function settled(prompt) {
  for (let i = 0; i < 80; i++) {
    const response = await fetch(`${base}/api/bots/${seed.meeting}/chat`);
    if (!response.ok) throw new Error(`chat read failed: HTTP ${response.status}`);
    const chat = await response.json();
    const task = chat.tasks.find(t => t.prompt === prompt);
    if (task && ['succeeded', 'failed', 'cancelled'].includes(task.status)) return task;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`task did not settle: ${prompt}`);
}

async function shoot(state, check) {
  for (const [name, viewport] of viewports) {
    const { context, page, errors } = await open(viewport);
    try {
      const card = page.locator('.proposal-card').last();
      await card.waitFor();
      await card.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      const text = await card.innerText();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: `${out}/mail-plan-card-${state}-${name}.png` });
      results[`${state}-${name}`] = { text, overflow, errors };
      if (!check(text) || overflow > 0 || errors.length) failures.push(`${state}-${name}`);
    } finally {
      await context.close();
    }
  }
}

async function send(prompt) {
  const { context, page, errors } = await open(viewports[0][1]);
  try {
    await page.fill('#chat-composer', prompt);
    await page.click('.composer-bottom > button');
    await settled(prompt);
    if (errors.length) failures.push(`send:${prompt}:${errors.join(';')}`);
  } finally {
    await context.close();
  }
}

async function confirmLast() {
  const { context, page, errors } = await open(viewports[0][1]);
  try {
    const card = page.locator('.proposal-card').last();
    await card.locator('.proposal-btn-confirm').click();
    await card.locator('.proposal-result, .proposal-error').first().waitFor();
    if (errors.length) failures.push(`confirm:${errors.join(';')}`);
  } finally {
    await context.close();
  }
}

async function readRoutines() {
  const response = await fetch(`${base}/api/bots/${seed.meeting}/details`);
  if (!response.ok) throw new Error(`details read failed: HTTP ${response.status}`);
  return (await response.json()).routines;
}

try {
  await send(ASK);
  await shoot('pending', text => ['新邮件到达时', '文件夹：收件箱', '条件：收件人 +minutes', '确认'].every(part => text.includes(part)));
  await confirmLast();
  await shoot('confirmed', text => text.includes('等邮件：收件箱 · 收件人 +minutes'));
  const plans = await readRoutines();
  results.saved = plans.filter(plan => plan.name === '邮件纪要').map(plan => ({ trigger: plan.trigger, nextRunAt: plan.nextRunAt }));
  if (results.saved.length !== 1 || results.saved[0].trigger?.to !== '+minutes') failures.push('saved plan');

  await send(ASK_REVOKED);
  // The folder is revoked between the card and its confirmation; Reports stays granted, so nothing is re-checked.
  const revoke = await fetch(`${base}/api/bots/${seed.meeting}/connectors/imap`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ resources: ['Reports'] }),
  });
  if (!revoke.ok) failures.push(`revoke ${revoke.status}`);
  await confirmLast();
  await shoot('revoked', text => text.includes('没有授权给这个助手，计划没有保存') && text.includes('助手详情的“连接”'));
  const afterRevoke = await readRoutines();
  results.afterRevokeCount = afterRevoke.length;
  if (afterRevoke.length !== plans.length) failures.push('revoked card unexpectedly saved a plan');
} finally {
  await browser.close();
  writeFileSync(`${out}/mail-plan-chat-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
}
console.log(JSON.stringify({ failures }));
if (failures.length) process.exit(1);
