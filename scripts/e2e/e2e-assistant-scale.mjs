import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openApplication } from '../../dist/server/app/bootstrap.js';
import { createHttpServer } from '../../dist/server/api/routes.js';

// After a build: pw-local --project <repo> node scripts/e2e/e2e-assistant-scale.mjs <evidence directory>
// Counts include Daily. This is synthetic browser evidence, not real model quality or final aesthetic acceptance.
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright');
const output = resolve(process.argv[2] ?? '/tmp/dailybot-assistant-scale-evidence');
const sizes = [1, 10, 30];
const viewports = [
  ['desktop', { width: 1280, height: 900 }],
  ['wide', { width: 1920, height: 1080 }],
  ['phone', { width: 375, height: 844 }],
];
const longName = '项目交付风险与跨部门待办追踪及证据核对专用助手';
const longPurpose = '只处理合成验收材料，整理负责人、期限、来源与待核问题，不执行任何外部操作。'.repeat(6);
const report = {
  startedAt: new Date().toISOString(), totalIncludesMain: true, synthetic: true,
  browser: 'Playwright managed Chromium with fresh contexts', cases: [], failures: [],
};
await mkdir(output, { recursive: true });
let browser;

function seed(app, count) {
  const main = app.bots.list().find(bot => bot.isMain);
  assert(main);
  const bots = [main];
  for (let index = 1; index < count; index++) {
    const name = index < 3 ? '同名会议助手'
      : index === 3 ? longName : `规模验收助手${String(index).padStart(2, '0')}`;
    bots.push(app.bots.create({ name, purpose: longPurpose }, `scale-bot-${index}`).bot);
  }
  for (const bot of bots) {
    // End synchronously before the scheduler can start: no real model or connection is used.
    const task = app.tasks.send(bot.botId, `合成输入 ${bot.botId}`, `scale-chat-${bot.botId}`);
    app.tasks.finish(task.taskId, 'succeeded', `合成会话校验 ${bot.botId}`);
  }
  return bots;
}

function seedResponsibility(app, main, key) {
  const request = app.tasks.send(main.botId, '创建一个合成会议助手，职责是整理会议', `roster-card-${key}`);
  app.tasks.finish(request.taskId, 'succeeded', '请确认创建助手。');
  const card = app.proposals.create({
    runId: request.runId, taskId: request.taskId, botId: main.botId, tool: 'create_bot',
    args: { name: '合成会议助手', purpose: '整理会议' },
    instruction: '创建一个合成会议助手，职责是整理会议', summary: '创建合成会议助手',
  });
  const failure = app.tasks.send(main.botId, '合成失败验收', `roster-failure-${key}`);
  app.tasks.finish(failure.taskId, 'failed', undefined, '合成验收：没有完成这次任务');
  return card;
}

async function inspect(page) {
  return page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    theme: document.documentElement.dataset.theme,
    clippedNames: [...document.querySelectorAll('.sidebar .bot-item-text')]
      .filter(element => element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight)
      .map(element => element.textContent),
  }));
}

async function openNavigation(page, phone) {
  if (phone) await page.getByRole('button', { name: '打开 Bot 列表', exact: true }).click();
  else await page.getByRole('button', { name: '展开助手列表', exact: true }).click();
  await page.getByRole('searchbox', { name: '搜索助手', exact: true }).waitFor();
}

async function verify(page, bots, phone, prefix, colorScheme) {
  const nav = page.getByRole('navigation', { name: 'Bot 列表' });
  const items = nav.locator('.bot-item');
  await openNavigation(page, phone);
  assert.equal(await items.count(), bots.length, 'Every assistant is listed');
  const mainItem = nav.locator(`[data-bot-id="${bots[0].botId}"]`);
  assert.equal(await mainItem.locator('.bot-item-status').innerText(), '上次任务失败');
  assert.equal(await mainItem.locator('.bot-item-attention').innerText(), '1 件待处理');
  assert((await mainItem.getAttribute('aria-label')).includes('主助手'));
  assert((await mainItem.getAttribute('aria-label')).includes('1 件待处理'));
  assert.equal(await mainItem.locator('button, a').count(), 0, 'Status adds no nested destination');
  const labels = await items.locator('.bot-item-text').allTextContents();
  for (const bot of bots) {
    const button = nav.locator(`[data-bot-id="${bot.botId}"]`);
    assert((await button.getAttribute('aria-label')).includes(bot.name), 'Accessible name preserves full identity');
    assert((await button.locator('.bot-item-text').textContent()).startsWith(bot.name), 'Label preserves full name');
  }
  if (bots.length > 1) {
    assert.equal(labels.filter(label => label.startsWith('同名会议助手')).length, 2);
    assert.equal(new Set(labels.filter(label => label.startsWith('同名会议助手'))).size, 2, 'Same names are distinguished');
    const long = nav.locator(`[data-bot-id="${bots[3].botId}"]`);
    await long.scrollIntoViewIfNeeded();
    if (!phone) {
      await long.hover();
      const tip = page.locator('.presence-tip.right').filter({ hasText: longName });
      await tip.waitFor({ state: 'visible' });
      assert.equal(await tip.locator('b').textContent(), longName);
      assert.equal(await tip.locator('span').textContent(), longPurpose);
    }
    await page.screenshot({ path: join(output, `${prefix}-long-name.png`), fullPage: true });
    await page.mouse.move(500, 10);
  }
  if (phone) {
    assert.equal(await nav.locator('.rail-new .rail-label').textContent(), '新建');
    assert.equal(await nav.locator('.rail-results .rail-label').textContent(), '成果');
  }
  const expanded = await inspect(page);
  assert.equal(expanded.theme, colorScheme);
  assert.equal(expanded.overflow, false, 'Expanded navigation has no horizontal page overflow');
  if (phone) assert.deepEqual(expanded.clippedNames, [], 'Phone names are visually complete');
  await page.screenshot({ path: join(output, `${prefix}-navigation.png`), fullPage: true });

  const last = bots.at(-1);
  const search = nav.getByRole('searchbox', { name: '搜索助手', exact: true });
  await search.fill(last.name);
  const matches = bots.length === 1 ? 1 : 2; // Daily remains as a stable anchor during search.
  await page.waitForFunction(expected => document.querySelectorAll('.sidebar .bot-item').length === expected, matches);
  assert.equal(await nav.locator(`[data-bot-id="${last.botId}"]`).count(), 1, 'Search finds exact target');
  await page.screenshot({ path: join(output, `${prefix}-search.png`), fullPage: true });
  await search.fill('同名会议助手');
  if (bots.length > 1) assert.equal(await items.count(), 3, 'Search preserves both same-name identities and Daily');
  await search.press('Tab');
  assert.equal(await mainItem.evaluate(element => element === document.activeElement), true);
  if (bots.length > 1) await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.waitForFunction(id => document.querySelector('.sidebar [aria-current="page"]')?.dataset.botId === id,
    bots.length > 1 ? bots[1].botId : bots[0].botId);
  if (phone) await openNavigation(page, true);
  await search.fill('');
  const target = nav.locator(`[data-bot-id="${last.botId}"]`);
  await target.scrollIntoViewIfNeeded();
  const scrollTop = await nav.locator('.bot-list').evaluate(element => element.scrollTop);
  if (bots.length === 30) assert(scrollTop > 0, 'Selecting the final assistant requires scrolling the list');
  await page.screenshot({ path: join(output, `${prefix}-list-end.png`), fullPage: true });
  await target.click();
  await page.waitForFunction(({ id, name }) => {
    const heading = document.querySelector('.bot-heading strong');
    const selected = document.querySelector('.sidebar .bot-item[aria-current="page"]');
    return heading?.textContent === name && selected?.getAttribute('data-bot-id') === id
      && document.querySelector('.messages')?.textContent.includes(`合成会话校验 ${id}`);
  }, { id: last.botId, name: last.name });
  if (phone) assert.equal(await nav.getAttribute('class').then(value => value.includes(' open')), false);
  const selected = await inspect(page);
  assert.equal(selected.overflow, false, 'Selected conversation has no horizontal page overflow');
  await page.screenshot({ path: join(output, `${prefix}-selected.png`), fullPage: true });
  return { labels, expanded, selected, selectedBotId: last.botId, scrollTop, searchMatches: matches };
}

try {
  browser = await chromium.launch();
  for (const count of sizes) {
    const dataDir = await mkdtemp(join(tmpdir(), 'dailybot-scale-'));
    let app;
    let server;
    try {
      app = await openApplication({ dataDir, delayMs: 1 });
      const bots = seed(app, count);
      server = await createHttpServer(app, { dataDir });
      const origin = await server.listen({ host: '127.0.0.1', port: 0 });
      for (const [viewportName, viewport] of viewports) {
        for (const colorScheme of ['light', 'dark']) {
          const prefix = `${count}-${viewportName}-${colorScheme}`;
          const entry = { count, viewportName, viewport, colorScheme, passed: false, pageErrors: [] };
          const card = seedResponsibility(app, bots[0], prefix);
          const context = await browser.newContext({ viewport, colorScheme, reducedMotion: 'reduce', isMobile: viewportName === 'phone' });
          const page = await context.newPage();
          page.on('pageerror', error => entry.pageErrors.push(error.message));
          try {
            await context.addInitScript(theme => localStorage.setItem('dailybot.theme', theme), colorScheme);
            await page.goto(origin);
            await page.locator('.bot-heading strong').waitFor();
            entry.evidence = await verify(page, bots, viewportName === 'phone', prefix, colorScheme);
            const dismissed = await page.request.post(`${origin}/api/proposals/${card.proposalId}/dismiss`);
            assert(dismissed.ok(), `Dismiss returns ${dismissed.status()}`);
            await page.waitForFunction(id => {
              const label = document.querySelector(`[data-bot-id="${id}"]`)?.getAttribute('aria-label');
              return Boolean(label) && !label.includes('件待处理');
            }, bots[0].botId);
            entry.pendingClearedViaEvents = true;
            assert.deepEqual(entry.pageErrors, [], 'No page errors');
            entry.passed = true;
          } catch (error) {
            entry.error = String(error);
            report.failures.push({ prefix, error: entry.error });
            await page.screenshot({ path: join(output, `${prefix}-failure.png`), fullPage: true });
          } finally {
            report.cases.push(entry);
            console.log(JSON.stringify({ prefix, passed: entry.passed, error: entry.error }));
            await context.close();
          }
        }
      }
      assert.equal(app.store.calls(), 0, 'Scale evidence must not invoke any model');
    } finally {
      await server?.close();
      await app?.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  }
} finally {
  await browser?.close();
  report.finishedAt = new Date().toISOString();
  await writeFile(join(output, 'assistant-scale.json'), `${JSON.stringify(report, null, 2)}\n`);
}
if (report.failures.length) process.exitCode = 1;
