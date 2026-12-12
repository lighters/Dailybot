import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/127\.0\.0\.1:\d+$/u.test(base), 'Use a separate loopback Faux host');
mkdirSync(out, { recursive: true });
const report = { synthetic: true, realProductHttp: true, cases: [], failures: [], errors: [], browserWrites: [] };
const api = async (path) => {
  const response = await fetch(base + path);
  assert(response.ok, `${path}: ${response.status}`);
  return response.json();
};
async function textGeometry(locator, nameField) {
  return locator.evaluate((element, field) => {
    const bounds = (field ? element.parentElement : element).getBoundingClientRect();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const lines = [];
    let within = true;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let index = 0; index < node.length; index++) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0)
          continue;
        if (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)
          within = false;
        let line = lines.find(value => Math.abs(value.y - rect.y) < 1);
        if (!line) {
          line = { y: rect.y, text: '' };
          lines.push(line);
        }
        line.text += node.textContent[index];
      }
    }
    return { text: element.textContent, lines: lines.map(value => value.text), within, width: bounds.width };
  }, nameField);
}
const browser = await chromium.launch();
try {
  assert.equal((await api('/api/status')).mode, 'simulation');
  const variants = [1280, 1920, 375].flatMap(width => seed.cases.map(item => ({ width, theme: 'light', item })));
  variants.push(...[1280, 1920, 375].map(width => ({
    width, theme: 'dark', item: seed.cases.find(item => item.kind === 'en-limit'),
  })));
  for (const { width, theme, item } of variants) {
    for (const key of ['Enter', 'Space']) {
      const page = await browser.newPage({
        viewport: { width, height: width === 375 ? 812 : 900 },
        colorScheme: theme,
        reducedMotion: 'reduce',
      });
      const name = `${theme}-${width}-${item.kind}-${key}`;
      page.on('pageerror', error => report.errors.push(`${name}: ${error.message}`));
      page.on('request', request => {
        if (request.url().startsWith(base) && !['GET', 'HEAD'].includes(request.method())) {
          report.browserWrites.push({ method: request.method(), path: new URL(request.url()).pathname });
        }
      });
      await page.addInitScript(({ dailyId, theme }) => {
        localStorage.setItem('dailybot.onboarding.completed', 'true');
        localStorage.setItem('dailybot.selected', dailyId);
        localStorage.setItem('dailybot.theme', theme);
      }, { dailyId: seed.dailyId, theme });
      await page.goto(base);
      await page.locator('#chat-composer').waitFor();
      if (await page.locator('.mobile-menu').isVisible()) {
        await page.locator('.mobile-menu').click();
        await page.locator('.sidebar.open').waitFor();
      }
      await page.locator('.rail-goals').click();
      await page.locator('.side-panel .result-open').filter({ hasText: item.goalTitle }).click();
      const row = page.locator('.goal-page>.panel-card>.panel-row').filter({
        has: page.getByText('负责', { exact: true }),
      });
      const value = row.locator('.panel-row-main>span');
      const button = row.getByRole('button');
      const goal = page.locator('.goal-page');
      const heading = goal.getByRole('heading', { name: `「${item.name}」的计划`, exact: true });
      const addPlan = goal.getByRole('button', { name: '为此目标添加计划' });
      const caption = page.locator('.goal-page>.details-caption').filter({ hasText: item.name });
      await caption.waitFor();
      await row.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const geometry = await textGeometry(value, true);
      const headingGeometry = await textGeometry(heading, false);
      const addGeometry = await textGeometry(addPlan, false);
      const addRect = await addPlan.boundingBox();
      const headingRect = await heading.boundingBox();
      const captionGeometry = await textGeometry(caption, false);
      const visibleLabel = await button.innerText();
      const accessibleLabel = await button.getAttribute('aria-label');
      const rect = await button.boundingBox();
      const result = {
        name, geometry, headingGeometry, addGeometry, addRect, captionGeometry, visibleLabel, accessibleLabel, buttonRect: rect,
      };
      if (!addRect || !headingRect || !addGeometry.within || addGeometry.lines.length !== 1
        || addRect.width < 44 || addRect.height < 44 || addRect.x + addRect.width > width
        || headingRect.x + headingRect.width > addRect.x) {
        report.failures.push(`${name}: 添加计划 must fit on one line beside the owner without overlap`);
      }
      if (geometry.text !== item.name || !geometry.within || !headingGeometry.within || !captionGeometry.within) {
        report.failures.push(`${name}: full name must remain inside its visible text container`);
      }
      if (item.kind === 'exact' && geometry.lines.length !== 1) {
        report.failures.push(`${name}: the eight-character name must not leave its last character on another line`);
      }
      if (visibleLabel !== '打开聊天' || accessibleLabel !== `打开聊天：${item.name}`) {
        report.failures.push(`${name}: one concise action must still name the correct assistant accessibly`);
      }
      if (!rect || rect.width < 44 || rect.height < 44)
        report.failures.push(`${name}: action target must stay at least 44px`);
      if (key === 'Enter')
        await page.screenshot({ path: join(out, `owner-${theme}-${width}-${item.kind}.png`) });
      // The new action shares a line with long names. Click near the last character or activate it with the keyboard.
      if (key === 'Enter' && addRect) {
        await addPlan.click({ position: { x: addRect.width - 11, y: addRect.height / 2 } });
      } else {
        await addPlan.press(key);
      }
      const form = page.locator('.details-form');
      await form.waitFor();
      assert((await form.innerText()).includes(`由「${item.name}」执行`));
      assert.equal(await form.getByLabel('名称', { exact: true }).inputValue(), item.goalTitle);
      await form.getByRole('button', { name: '取消', exact: true }).click();
      await heading.waitFor();
      const loaded = page.waitForResponse(response => response.url().startsWith(`${base}/api/bots/${item.botId}/chat`));
      await button.focus();
      await page.keyboard.press(key);
      await loaded;
      await page.locator('.side-panel').waitFor({ state: 'detached' });
      await page.locator('#chat-composer').waitFor();
      const selected = await page.evaluate(() => localStorage.getItem('dailybot.selected'));
      assert.equal(selected, item.botId);
      assert((await page.locator('.bot-heading').innerText()).includes(item.name));
      assert.equal((await api(`/api/bots/${item.botId}/chat`)).tasks.length, 0);
      result.keyboardBotId = selected;
      report.cases.push(result);
      await page.close();
    }
  }
  const status = await api('/api/status');
  report.modelRequests = status.modelRequests;
  report.liveRequests = status.liveRequests;
  assert.equal(status.modelRequests, 0);
  assert.equal(status.liveRequests, 0);
  assert(report.browserWrites.every(request => request.path.endsWith('/notifications/seen')));
}
catch (error) {
  report.errors.push(error instanceof Error ? error.message : String(error));
}
finally {
  await browser.close();
  writeFileSync(join(out, 'goal-owner-layout-e2e.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ cases: report.cases.length, failures: report.failures, errors: report.errors }));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
