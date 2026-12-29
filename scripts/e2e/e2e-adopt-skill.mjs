import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const { botId, results } = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Only run against the isolated local host');
const evidence = { fixtures: 'synthetic, no model requests', errors: [], warnings: [], captures: [] };
const sensitive = /QX-17|周一鸣|联系人|合成项目|第一周|第二周|第三周|内部代号/u;

async function read(path) {
  const response = await fetch(base + path);
  assert.equal(response.status, 200, path);
  return response.json();
}
const practice = index => read('/api/deliverables/' + encodeURIComponent(results[index].id) + '/practice');
const button = (root, name) => root.getByRole('button', { name, exact: true });
const stage = page => page.locator('.page-stage');
const panel = root => root.locator('.result-practice');

async function load(browser, width, height) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => evidence.errors.push(error.message));
  page.on('console', event => {
    if (event.type() === 'error') evidence.errors.push(event.text());
    if (event.type() === 'warning') evidence.warnings.push(event.text());
  });
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.locator('.messages .page-card-open').first().waitFor();
  assert.equal(new URL(page.url()).origin, base);
  assert.match(await page.title(), /Dailybot/iu);
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
  return page;
}

async function capture(page, name, target) {
  await page.evaluate(() => document.fonts.ready);
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  assert(box && box.width > 120 && box.x >= -1 && box.x + box.width <= page.viewportSize().width + 1);
  assert(await target.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'No unintended horizontal scrolling');
  await page.screenshot({ path: `${out}/${name}.png`, animations: 'disabled' });
  evidence.captures.push(name);
}

async function open(page, index) {
  await button(page, '打开' + results[index].title).click();
  await stage(page).getByRole('heading', { name: results[index].title, exact: true }).first().waitFor();
  return panel(stage(page));
}

assert.equal((await read('/api/status')).mode, 'simulation');
assert.deepEqual((await read('/api/skills')).skills, []);
const browser = await chromium.launch();
try {
  const desktop = await load(browser, 1280, 880);
  const simulation = await open(desktop, 0);
  assert.equal(await simulation.count(), 0);
  assert.equal((await practice(0)).eligible, false);
  await button(stage(desktop), '关闭文档').click();

  const first = await open(desktop, 1);
  await button(first, '标记已采用').waitFor();
  assert.equal((await practice(1)).adopted, false);
  await button(first, '标记已采用').click();
  await button(first, '撤销采用').waitFor();
  assert.equal(await button(first, '保存做法').count(), 0);
  await button(first, '撤销采用').click();
  await button(first, '标记已采用').waitFor();
  await button(stage(desktop), '历史与管理').click();
  const history = panel(desktop.locator('.task-panel'));
  await button(history, '标记已采用').click();
  await button(history, '撤销采用').waitFor();
  await capture(desktop, 'adoption-history', history);
  assert.equal((await practice(1)).adopted, true);

  await desktop.goto(base);
  const second = await open(desktop, 2);
  await button(second, '标记已采用').click();
  await button(second, '保存做法').waitFor();
  await capture(desktop, 'adoption-suggestion', second);
  assert.equal((await practice(2)).proposal, undefined);
  await button(second, '保存做法').click();
  await button(second, '取消').click();
  await second.getByText('已取消', { exact: true }).waitFor();
  assert.deepEqual((await read('/api/skills')).skills, []);
  await button(stage(desktop), '关闭文档').click();

  const third = await open(desktop, 3);
  await button(third, '标记已采用').click();
  await button(third, '保存做法').click();
  const preview = third.locator('.proposal-card');
  await button(preview, '保存为技能').waitFor();
  assert.doesNotMatch(await preview.innerText(), sensitive);
  assert.match(await preview.innerText(), /不会自动启用/u);
  assert.match(await preview.locator('.proposal-preview').innerText(), /进展.*\n.*风险.*\n.*下一步/u);
  assert.deepEqual((await read('/api/skills')).skills, []);
  await capture(desktop, 'adoption-preview', preview);

  const phone = await load(browser, 375, 812);
  const restored = await open(phone, 3);
  await button(restored, '保存为技能').waitFor();
  const body = restored.locator('.proposal-preview');
  assert(await body.evaluate(node => node.scrollHeight <= node.clientHeight + 1), 'Read all steps without a nested scroll');
  await capture(phone, 'adoption-phone-preview', restored.locator('.proposal-card'));
  await button(restored, '保存为技能').click();
  await restored.locator('.proposal-result').waitFor();
  await third.locator('.proposal-result').waitFor();
  await capture(phone, 'adoption-phone-saved', restored.locator('.proposal-card'));
  const { skills } = await read('/api/skills');
  assert.equal(skills.length, 1);
  assert.doesNotMatch(JSON.stringify(skills), sensitive);
  assert.deepEqual((await read('/api/bots/' + botId + '/skills')).skillIds, []);
  assert.equal((await practice(3)).proposal.status, 'confirmed');
  // A second device can change one adoption while the weekly count is open. No per-task data enters the counter.
  await button(stage(desktop), '关闭文档').click();
  let summaries = 0;
  desktop.on('request', request => { if (request.url().endsWith('/api/deliverables/weekly')) summaries++; });
  await desktop.locator('.rail-results').click();
  const week = desktop.locator('.results-week');
  await week.waitFor({ timeout: 4000 });
  assert.equal(summaries, 0);
  await week.locator('summary').click();
  await week.getByText('标记采用 3 份 · 完成 3 份', { exact: true }).waitFor();
  assert.doesNotMatch(JSON.stringify(await read('/api/deliverables/weekly')), sensitive);
  await capture(desktop, 'adoption-week', week);
  await button(restored, '撤销采用').click();
  await week.getByText('标记采用 2 份 · 完成 3 份', { exact: true }).waitFor();
  assert.equal((await read('/api/skills')).skills.length, 1);
  evidence.skill = skills[0].name;
  assert.deepEqual(evidence.errors, []);
} finally {
  await browser.close();
  writeFileSync(out + '/adoption.json', JSON.stringify(evidence, null, 2));
}
