// Review a document from another conversation, reuse an exact version, and save the plan only with its author.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE;
const browser = await chromium.launch();
const report = { synthetic: true, checks: [], errors: [], writes: [] };
const request = async path => {
  const response = await fetch(base + path);
  assert.equal(response.status, 200, path);
  return response.json();
};
const plans = async id => (await request(`/api/bots/${id}/details`)).routines;
const button = (root, name) => root.getByRole('button', { name, exact: true });
async function rail(page, selector) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator(selector).click();
  await page.locator('.sidebar.open').waitFor({ state: 'detached' });
}

async function delayOpen(page, history) {
  const url = `${base}/api/tasks/${seed.amended.taskId}`;
  await button(history, '按此方式定时做').waitFor();
  const { promise, resolve } = Promise.withResolvers();
  await page.route(url, async route => {
    await promise;
    await route.continue();
  }, { times: 1 });
  const request = page.waitForRequest(url);
  await button(history, '打开第 2 版').click();
  await request;
  return async () => {
    const response = page.waitForResponse(url);
    resolve();
    await (await response).finished();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
}

try {
  const source = await request(`/api/tasks/${seed.first.taskId}`);
  const amended = await request(`/api/tasks/${seed.amended.taskId}`);
  for (const [width, colorScheme] of [[1280, 'light'], [375, 'dark'], [1920, 'dark'], [375, 'light']]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 375 ? 812 : 960 }, colorScheme, reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    page.on('pageerror', error => report.errors.push(error.message));
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/routines')) report.writes.push(new URL(req.url()).pathname);
    });
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await page.locator('#chat-composer').waitFor();
    const startInGroup = width === 375;
    await rail(page, startInGroup ? `.group-item[aria-label^="打开群聊 ${seed.groupName}"]` : `.bot-item[data-bot-id="${seed.other}"]`);
    await page.locator(startInGroup ? '.group-heading' : '.bot-heading').waitFor();
    const originalChat = await page.evaluate(() => localStorage.getItem('dailybot.selected'));
    if (!startInGroup) {
      await page.locator('.library-context-adjust').click();
      const checked = page.locator('.library-chooser input:checked');
      assert.equal(await checked.count(), 6);
      for (let n = 0; n < 6; n++) await checked.first().uncheck();
      await button(page.locator('.library-chooser'), '完成').click();
    }
    await page.locator('#chat-composer').fill('原会话未发出的草稿');
    const before = await plans(seed.owner);
    await rail(page, '.rail-results');
    await page.locator('.results-candidates summary').click();
    const entry = page.locator('.result-entry').filter({ hasText: seed.amended.title });
    await button(entry, '历史与管理').click();
    const history = page.locator('.task-panel').filter({ has: page.locator('#result-history-title') });
    await history.getByLabel('选择版本').selectOption(seed.first.id);
    await button(history, '打开第 1 版').waitFor();
    await button(history, '按此方式定时做').click();
    const form = page.locator('.details-form').filter({ has: page.locator('.routine-source-choice') });
    await form.waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('dailybot.selected')), originalChat);
    await form.getByText(`由「${seed.ownerName}」执行`, { exact: true }).waitFor();
    assert.equal(await form.locator('input[maxlength="60"]').inputValue(), seed.first.title);
    assert.equal(await form.locator('textarea').inputValue(), source.prompt);
    assert.equal(await form.getByRole('radio', { name: /固定当时/u }).isChecked(), true);
    assert.equal(source.libraryContext.length, 6);
    assert.equal(source.librarySnapshot.length, 8);
    assert.match(await form.locator('.routine-source-choice').innerText(), /固定当时的 8 篇资料快照/u);
    assert.match(await form.locator('.routine-source-choice legend').innerText(), /第 1 版/u);
    assert.equal((await plans(seed.owner)).length, before.length);
    await page.screenshot({ path: join(out, `reuse-${width}-${colorScheme}.png`) });
    if (width === 1280) {
      await page.route(`**/api/bots/${seed.owner}/connectors/imap`, route => route.fulfill({
        json: { resources: ['INBOX'], titles: { INBOX: '项目秘书收件箱' } },
      }));
      const schedule = form.getByLabel('执行计划', { exact: false });
      await schedule.selectOption('mail');
      const folders = form.getByLabel('邮箱文件夹', { exact: false });
      await folders.selectOption({ label: '项目秘书收件箱' });
      assert.equal(await folders.inputValue(), 'INBOX');
      await schedule.selectOption('daily');
      await form.getByRole('radio', { name: /最新资料/u }).check();
      assert.match(await form.locator('.routine-source-choice').innerText(), /不沿用原先的筛选和临时附件/u);
      const receipt = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/routines'));
      await button(form, '添加计划').click();
      const response = await receipt;
      assert.equal(response.status(), 201);
      const plan = await response.json();
      assert.deepEqual(plan.source, { taskId: seed.first.taskId, title: seed.first.title, materials: 'latest' });
      await page.locator('.routine-receipt', { hasText: seed.first.title }).waitFor();
      await button(page, '返回成果历史').click();
    } else {
      await button(form, '取消').click();
    }
    await form.waitFor({ state: 'hidden' });
    await button(history, '打开第 1 版').waitFor();
    assert.equal(await history.getByLabel('选择版本').inputValue(), seed.first.id);
    assert.equal((await plans(seed.owner)).length, before.length + Number(width === 1280));
    assert.equal((await plans(seed.other)).length, 0);
    await button(page, '关闭面板').click();
    assert.equal(await page.locator('#chat-composer').inputValue(), '原会话未发出的草稿');
    if (!startInGroup) assert.match(await page.locator('.library-context-line').innerText(), /这次不附带资料/u);
    // The first render under the new heading must already own its draft. Waiting for the final value hides a flash.
    await page.evaluate(name => {
      const observer = new MutationObserver(() => {
        const composer = document.querySelector('#chat-composer');
        if (!composer || document.querySelector('.bot-heading strong')?.textContent !== name) return;
        observer.disconnect();
        window.firstOwnerDraft = composer.value;
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    }, seed.ownerName);
    await rail(page, `.bot-item[data-bot-id="${seed.owner}"]`);
    await page.waitForFunction(name => document.querySelector('.bot-heading strong')?.textContent === name, seed.ownerName);
    assert.equal(await page.evaluate(() => window.firstOwnerDraft), '');
    assert.equal(await page.locator('#chat-composer').inputValue(), '');
    await button(page, '打开' + seed.amended.title).last().click();
    const reader = page.locator('.page-document');
    await reader.getByText('林宁跟进验收。', { exact: false }).waitFor();
    await button(reader, '历史与管理').click();
    await button(history, '打开第 2 版').waitFor();
    const lateResponse = width === 1280 ? await delayOpen(page, history) : undefined;
    await button(history, '按此方式定时做').click();
    await form.waitFor();
    assert.equal(await form.locator('input[maxlength="60"]').inputValue(), seed.amended.title);
    assert.equal(await form.locator('textarea').inputValue(), amended.prompt);
    assert.match(await form.locator('.routine-source-choice legend').innerText(), /第 2 版/u);
    if (lateResponse) {
      await form.locator('textarea').fill('每周五核对验收记录');
      await lateResponse();
      assert.equal(await reader.count(), 0, 'an old task lookup cannot interrupt this draft');
      assert.equal(await form.locator('textarea').inputValue(), '每周五核对验收记录');
    }
    await button(form, '取消').click();
    await button(page, '关闭面板').click();
    await rail(page, startInGroup ? `.group-item[aria-label^="打开群聊 ${seed.groupName}"]` : `.bot-item[data-bot-id="${seed.other}"]`);
    await page.waitForFunction(() => document.querySelector('#chat-composer')?.value === '原会话未发出的草稿');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    report.checks.push({ width, colorScheme, startInGroup, saved: width === 1280 });
    await context.close();
  }
  assert.deepEqual(report.writes, [`/api/bots/${seed.owner}/routines`]);
  assert.deepEqual(report.errors, []);
} finally {
  await writeFile(join(out, 'result-reuse.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
