// Start in another assistant's chat. A goal can draft work without a source result, a guessed schedule, or a write.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const browser = await chromium.launch();
const report = { synthetic: true, cases: [], errors: [] };
const button = (root, name) => root.getByRole('button', { name, exact: true });
const endpoint = `${base}/api/bots/${seed.owner}/routines`;
async function read(path) {
  const response = await fetch(base + path);
  assert.equal(response.status, 200);
  return response.json();
}
const goals = async () => (await read('/api/goals')).goals;
const plans = async () => (await read(`/api/bots/${seed.owner}/details`)).routines;
async function rail(page, selector) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator(selector).click();
  await page.locator('.sidebar.open').waitFor({ state: 'detached' });
}
async function openGoal(page, name) {
  await page.locator('.side-panel .result-open', { hasText: name }).click();
  await page.locator('.goal-page').waitFor();
}
const start = page => button(page, '为此目标添加计划');

try {
  assert.equal((await read('/api/status')).mode, 'simulation');
  for (const width of [375, 1280, 1920]) {
    const viewport = { width, height: width === 375 ? 812 : 960 };
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce', colorScheme: width === 1280 ? 'dark' : 'light' });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    page.on('pageerror', e => report.errors.push(e.message));
    const writes = [];
    page.on('request', r => {
      if (r.method() === 'POST' && r.url().endsWith('/routines')) writes.push({ url: r.url(), ...r.postDataJSON() });
    });
    const initial = await plans();
    const selected = (await goals()).find(g => g.goalId === seed.goalId);
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    const group = width === 375;
    await rail(page, group ? `.group-item[aria-label^="打开群聊 ${seed.groupName}"]` : `.bot-item[data-bot-id="${seed.other}"]`);
    const chat = page.locator(group ? '.group-heading' : '.bot-heading');
    await chat.waitFor();
    if (!group) {
      await page.locator('.library-context-adjust').click();
      const checked = page.locator('.library-chooser input:checked');
      assert.equal(await checked.count(), 6);
      for (let n = 0; n < 6; n++) await checked.first().uncheck();
      await button(page.locator('.library-chooser'), '完成').click();
      assert.match(await page.locator('.library-context-line').innerText(), /这次不附带资料/u);
    }
    await page.locator('#chat-composer').fill('原会话的工作草稿');
    await rail(page, '.rail-goals');
    for (const inactive of [seed.hold, seed.settled]) {
      await openGoal(page, inactive.title);
      assert.equal(await start(page).count(), 0);
      await button(page, '返回目标').click();
    }
    await openGoal(page, seed.deliverable);
    await start(page).waitFor();
    await start(page).evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: join(out, `goal-create-${width}.png`) });
    await start(page).click();
    const form = page.locator('.details-form');
    await form.waitFor();
    assert((await form.innerText()).includes(`由「${seed.ownerName}」执行`));
    assert.equal(await form.getByLabel('名称', { exact: true }).inputValue(), selected.title);
    assert.equal(await form.getByLabel('任务内容').inputValue(), selected.deliverable);
    assert.equal(await form.getByLabel('关联目标（可选）').inputValue(), `${selected.goalId}:${selected.revision}`);
    const cadence = form.getByLabel('执行计划');
    const add = button(form, '添加计划');
    assert.equal(await cadence.inputValue(), '');
    assert(await add.isDisabled());
    assert.equal(await form.locator('.routine-preview-run,.routine-source-choice').count(), 0);
    assert(!await form.getByRole('checkbox', { name: /自动保存每次交付/u }).isChecked());
    assert(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page.screenshot({ path: join(out, `goal-draft-${width}.png`) });
    await button(form, '取消').click();
    await start(page).waitFor();
    assert((await page.locator('.goal-page').innerText()).includes(selected.deliverable));
    await button(page, '关闭面板').click();
    await chat.waitFor();
    await page.waitForFunction(() => document.querySelector('#chat-composer')?.value === '原会话的工作草稿');
    if (!group) {
      const sent = page.waitForResponse(r => r.request().method() === 'POST' && r.url() === `${base}/api/bots/${seed.other}/messages`);
      await page.locator('#chat-composer').press('Enter');
      const result = await sent;
      assert.equal(result.status(), 202);
      assert.deepEqual(result.request().postDataJSON().noteIds, [], 'cancelling a plan must not widen an explicit empty selection');
      const task = await result.json();
      assert.equal(task.libraryContext?.length ?? 0, 0);
      assert.equal(task.librarySnapshot?.length ?? 0, 0);
    }
    assert.equal((await plans()).length, initial.length);
    assert.deepEqual(writes, []);
    await rail(page, '.rail-goals');
    await openGoal(page, seed.deliverable);
    await start(page).click();
    await cadence.selectOption('weekly');
    await form.locator('.routine-preview-run').first().waitFor();
    const name = `周会验收跟进 · ${width}`;
    await form.getByLabel('名称', { exact: true }).fill(name);
    const saved = page.waitForResponse(r => r.request().method() === 'POST' && r.url() === endpoint);
    await add.click();
    const response = await saved;
    assert.equal(response.status(), 201);
    const plan = await response.json();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].url, endpoint);
    assert.deepEqual(writes[0].goal, { goalId: selected.goalId, expectedRevision: selected.revision });
    assert.equal(writes[0].source, undefined);
    assert.equal(plan.prompt, selected.deliverable);
    assert.equal(plan.schedule.kind, 'calendar');
    assert.deepEqual(plan.schedule.weekdays, [1]);
    assert.equal(Boolean(plan.saveResults), false);
    await page.locator('.routine-receipt', { hasText: name }).waitFor();
    assert.equal((await plans()).length, initial.length + 1);
    const after = await goals();
    assert(after.find(g => g.goalId === selected.goalId).routineIds.includes(plan.id));
    assert.equal(after.find(g => g.goalId === seed.twin.goalId).routineIds, undefined);
    await button(page, '返回目标').click();
    await start(page).waitFor();
    const row = page.locator('.goal-plan', { hasText: name });
    await row.waitFor();
    assert.equal(await row.getByRole('switch').getAttribute('aria-checked'), 'true');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    report.cases.push({ width, group, created: writes.length, draftsPreserved: true });
    await context.close();
  }
  assert.deepEqual(report.errors, []);
  console.log(JSON.stringify(report));
} finally {
  await writeFile(join(out, 'goal-plan.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
