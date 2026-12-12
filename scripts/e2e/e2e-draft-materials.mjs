// The original chat's draft must not regain the default six notes when reading another assistant's delivery.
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
const choose = async (page, selector) => {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator(selector).click();
  await page.locator('.sidebar.open').waitFor({ state: 'detached' });
};
const notes = page => page.locator('.library-context-line');
const composer = page => page.locator('#chat-composer');
const other = `.bot-item[data-bot-id="${seed.other}"]`;
async function setScope(page, count) {
  await page.locator('.library-context-adjust').click();
  const chooser = page.locator('.library-chooser');
  const boxes = chooser.getByRole('checkbox');
  assert.equal(await boxes.count(), 8);
  const checked = chooser.locator('input:checked');
  assert.equal(await checked.count(), 6);
  for (let i = 0; i < 6; i++) await checked.first().uncheck();
  for (let i = 0; i < count; i++) await boxes.nth(7 - i).check();
  await button(chooser, '完成').click();
}

try {
  assert.equal((await (await fetch(base + '/api/status')).json()).mode, 'simulation');
  const endpoint = `${base}/api/bots/${seed.other}`;
  const { library } = await (await fetch(endpoint + '/details')).json();
  const verify = async (page, count) => {
    const sent = page.waitForResponse(r => r.request().method() === 'POST' && r.url() === endpoint + '/messages');
    await composer(page).press('Enter');
    const response = await sent;
    assert.equal(response.status(), 202);
    const task = await response.json();
    const expected = library.slice(0, count).map(note => note.id).sort();
    const ids = items => (items ?? []).map(note => note.noteId ?? note.id).sort();
    const actual = {
      request: response.request().postDataJSON().noteIds?.sort(), attached: ids(task.libraryContext), searchable: ids(task.librarySnapshot),
    };
    assert.deepEqual(actual, { request: expected, attached: expected, searchable: expected }, 'only the original selection may be sent');
    await notes(page).filter({ hasText: '附带 6 篇资料' }).waitFor();
  };
  for (const [width, count, reload] of [[1280, 0, false], [375, 2, true], [1920, 0, true]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
    await page.goto(base);
    await composer(page).waitFor();
    await choose(page, other);
    const text = `编辑中的资料范围测试 ${width}`;
    await composer(page).fill(text);
    await setScope(page, count);
    await choose(page, '.rail-goals');
    await page.locator('.side-panel .result-open', { hasText: seed.goalTitle }).click();
    const latest = page.locator(`.goal-run[data-task-id="${seed.last.taskId}"]`);
    await button(latest, '对比上期').click();
    await latest.locator('.goal-compare-source').first().click();
    await page.locator('.page-document').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('dailybot.selected')), seed.botId);
    await button(page, '关闭文档').click();
    await latest.locator('.goal-compare-source').first().waitFor();
    await button(page, '关闭面板').click();
    await choose(page, other);
    await page.locator('.library-context-adjust').waitFor();
    if (reload) {
      await page.reload();
      await page.locator('.library-context-adjust').waitFor();
    }
    assert.equal(await composer(page).inputValue(), text);
    const preview = await notes(page).innerText();
    await verify(page, count);
    assert.match(preview, count ? /附带 2 篇资料/u : /这次不附带资料/u);
    await page.reload();
    await notes(page).filter({ hasText: '附带 6 篇资料' }).waitFor();
    assert.equal(await composer(page).inputValue(), '');
    report.cases.push({ width, reload, count, resetAfterSend: true });
    await page.close();
  }
  assert.deepEqual(report.errors, []);
} finally {
  await writeFile(join(out, 'draft-materials.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
