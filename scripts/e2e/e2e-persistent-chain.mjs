import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

// Synthetic cards from seed-skill-draft + seed-goals; all product reads and writes use the isolated real host.
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = [];
async function get(path) {
  const response = await fetch(`${base}${path}`);
  assert.ok(response.ok, `${path}: ${response.status}`);
  return response.json();
}
const details = () => get(`/api/bots/${seed.botId}/details`);
const originalPlans = (await details()).routines.length;
try {
  for (const width of [1280, 1920, 375]) {
    const context = await browser.newContext({ viewport: { width, height: width === 1920 ? 1080 : 812 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.waitForSelector('#chat-composer');
    if (width === 1280) {
      const card = page.locator('.proposal-card').filter({ hasText: '技能草稿' });
      await card.getByText('保存为技能只保存做法', { exact: false }).waitFor();
      await card.getByRole('button', { name: '保存为技能', exact: true }).click();
      await card.locator('.proposal-result').waitFor();
      await page.reload();
      await page.locator('.proposal-card.status-confirmed').waitFor();
      assert.equal((await get('/api/skills')).skills.length, 1);
    }
    if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
    await page.locator('.bot-item').filter({ hasText: '研究助手' }).click();
    await page.locator('.bot-heading').click();
    await page.locator('.panel-link').filter({ hasText: '技能' }).click();
    await page.getByText('启用只让这个助手可用', { exact: false }).waitFor();
    const skillSwitch = page.getByRole('switch', { name: '启用技能 项目晨报（合成）', exact: true });
    assert.equal(await skillSwitch.getAttribute('aria-checked'), 'false');
    assert.match(await page.locator('.side-panel').innerText(), /第 1 版/u);
    await page.screenshot({ path: `${out}/chain-skills-${width}.png` });
    await page.getByRole('button', { name: '关闭面板', exact: true }).click();
    const result = page.locator('.message').filter({ hasText: '来源整理' }).filter({ has: page.locator('.deliverable-card') }).first();
    await result.waitFor();
    if (width === 1280) {
      await result.getByRole('button', { name: '保存为成果', exact: true }).click();
    }
    await result.getByText('这次做一次的成果', { exact: false }).waitFor();
    await page.screenshot({ path: `${out}/chain-result-${width}.png` });
    await result.getByRole('button', { name: '更多', exact: true }).click();
    const schedule = result.getByRole('menuitem', { name: '按此方式定时做', exact: true });
    assert.match(await schedule.getAttribute('title'), /只打开草稿，保存计划后才会执行/u);
    await schedule.click();
    await page.locator('.routine-source-choice').waitFor();
    assert.match(await page.locator('.routine-source-choice').innerText(), /固定当时的/u);
    await page.screenshot({ path: `${out}/chain-draft-${width}.png` });
    assert.equal((await details()).routines.length, originalPlans + (width === 1280 ? 0 : 1));
    if (width === 1280) {
      const skill = (await get('/api/skills')).skills[0];
      await page.getByLabel('按技能执行（可选）').selectOption(skill.skillId);
      await page.locator('.details-form button.details-primary').click();
      await page.locator('.side-panel .routine-source').waitFor();
      const plans = (await details()).routines;
      assert.equal(plans.length, originalPlans + 1);
      const plan = plans.find(item => item.source);
      assert.equal(plan.skillId, skill.skillId);
      assert.equal(plan.source.materials, 'snapshot');
      results.push({ planId: plan.id, sourceTaskId: plan.source.taskId, skillId: plan.skillId });
    } else {
      await page.locator('.routine-form-actions').getByRole('button', { name: '取消', exact: true }).click();
    }
    await page.reload();
    await page.waitForSelector('#chat-composer');
    assert.equal((await details()).routines.length, originalPlans + 1);
    if (await page.locator('.mobile-menu').isVisible()) await page.click('.mobile-menu');
    await page.locator('.rail-goals').click();
    await page.getByText('目标记录持续跟进的约定', { exact: false }).waitFor();
    await page.locator('.side-panel .result-open').filter({ hasText: '跟进 AI 编程助手的进展' }).click();
    await page.getByText('这里只关联已保存的计划', { exact: false }).waitFor();
    const linked = page.locator('.goal-plan').filter({ hasText: '来源整理' }).getByRole('switch');
    if (width === 1280) await linked.click();
    await page.waitForFunction(() => [...document.querySelectorAll('.goal-plan')].some(row =>
      row.textContent.includes('来源整理') && row.querySelector('[role=switch]')?.getAttribute('aria-checked') === 'true'));
    assert.equal((await get('/api/goals')).goals.find(goal => goal.goalId === seed.goalId).routineIds.length, 1);
    await page.screenshot({ path: `${out}/chain-goal-${width}.png` });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 0, `overflow at ${width}: ${overflow}`);
    assert.deepEqual(errors, []);
    results.push({ width, overflow, errors, plansAfterRefresh: (await details()).routines.length });
    await context.close();
  }
  writeFileSync(`${out}/persistent-chain-e2e.json`, `${JSON.stringify(results, null, 2)}\n`);
  console.log(JSON.stringify({ passed: true, results }));
} finally {
  await browser.close();
}
