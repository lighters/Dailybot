import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Self-contained, real browser regression against compiled output and a temporary Faux host; never personal data.
// DAILYBOT_E2E_PLAYWRIGHT=$(pw-local module-path) pw-local node scripts/e2e/e2e-group-reference.mjs <output directory>
const outDir = resolve(process.argv[2] ?? '');
assert(process.argv[2], 'An output directory is required');
mkdirSync(outDir, { recursive: true });
const root = resolve(import.meta.dirname, '../..');
const { openApplication } = await import(pathToFileURL(join(root, 'dist/server/app/bootstrap.js')).href);
const { createHttpServer } = await import(pathToFileURL(join(root, 'dist/server/api/routes.js')).href);
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const dataDir = await mkdtemp(join(tmpdir(), 'dailybot-group-reference-'));
let app;
let server;
let browser;
const report = { base: '', dataDir, simulation: true, startedAt: new Date().toISOString(), cases: [], failures: [] };
let base = '';
const waitFor = async (predicate, description) => {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  throw new Error(`Timed out: ${description}`);
};
const getChat = async groupId => {
  const response = await fetch(`${base}/api/groups/${groupId}/chat`);
  assert(response.ok);
  return response.json();
};
async function pick(page, bot) {
  await page.locator('#chat-composer').pressSequentially('@');
  await page.locator('.mention-picker [role="option"]').filter({ has: page.getByText(bot.name, { exact: true }) }).click();
}
try {
  app = await openApplication({ dataDir, delayMs: 1500, testSimulation: true, testHooks: { tokensPerSecond: 20 } });
  server = await createHttpServer(app, { dataDir });
  await server.listen({ host: '127.0.0.1', port: 0 });
  const address = server.server.address();
  assert(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
  report.base = base;
  browser = await chromium.launch();
  const first = app.bots.create({ name: '前序验收甲', purpose: '仅处理合成群聊验收事实' }, randomUUID()).bot;
  const second = app.bots.create({
    name: '后继验收乙', purpose: '核对前序回复或停止状态，保持待核项',
  }, randomUUID()).bot;
  const viewports = [
    ['desktop', { width: 1280, height: 800 }],
    ['wide', { width: 1920, height: 1000 }],
    ['phone', { width: 375, height: 812 }],
  ];
  for (const [viewportName, viewport] of viewports) {
    for (const stopFirst of [true, false]) {
      const name = stopFirst ? 'stopped-prior-has-no-reply' : 'successful-prior-retains-reference';
      const group = app.groups.create({
        name: `test-${viewportName}-${stopFirst ? 'stop' : 'success'}`, memberBotIds: [first.botId, second.botId], requestId: randomUUID(),
      });
      const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      const entry = { viewport: viewportName, name, errors };
      try {
        try {
          await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
          await page.goto(base);
          await page.locator('.chat-header').waitFor();
          if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
          await page.getByRole('button', { name: `打开群聊 ${group.name}，`, exact: false }).click();
          await page.locator('.group-conversation').waitFor();
          await pick(page, first);
          await pick(page, second);
          await page.locator('#chat-composer').pressSequentially(
            '合成验收：3项已完成，1项待核。依次核对，不使用外部工具。',
          );
          const sent = page.waitForResponse(response => response.url().endsWith(`/groups/${group.groupId}/messages`)
            && response.request().method() === 'POST');
          await page.getByRole('button', { name: '发送消息', exact: true }).click();
          const response = await sent;
          assert(response.ok());
          const parent = await response.json();
          if (stopFirst) {
            const stop = page.getByRole('button', { name: `停止 ${first.name}`, exact: true });
            await stop.waitFor();
            await stop.focus();
            const [stopped] = await Promise.all([
              page.waitForResponse(response => response.url().endsWith('/cancel') && response.request().method() === 'POST'),
              stop.press('Enter'),
            ]);
            assert(stopped.ok());
          }
          const state = await waitFor(async () => {
            const chat = await getChat(group.groupId);
            const task = chat.tasks.find(task => task.taskId === parent.taskId);
            return task && !['queued', 'running'].includes(task.status) ? chat : undefined;
          }, 'both group members settle');
          const children = state.delegatedTasks.filter(task => task.parentTaskId === parent.taskId);
          const prior = children.find(task => task.botId === first.botId);
          const later = children.find(task => task.botId === second.botId);
          assert(prior && later, 'Successor still starts after the first member');
          assert.equal(later.status, 'succeeded');
          entry.evidence = {
            parent: { taskId: parent.taskId, status: state.tasks.find(task => task.taskId === parent.taskId).status },
            first: { taskId: prior.taskId, status: prior.status, hasResponse: Boolean(prior.response?.trim()) },
            second: { taskId: later.taskId, status: later.status, priorDelegations: later.priorDelegations },
          };
          const expected = stopFirst ? `${first.name}已停止，未提供回复` : `参考了${first.name}的回复`;
          assert.equal(prior.status, stopFirst ? 'cancelled' : 'succeeded');
          assert.equal(Boolean(prior.response?.trim()), !stopFirst);
          const message = page.locator(`#task-message-${later.taskId}-assistant`);
          await message.waitFor();
          const label = await message.locator('.message-label').innerText();
          entry.evidence.label = label;
          assert(label.includes(expected), `Expected factual reference: ${expected}; actual: ${label}`);
          if (stopFirst) assert(!label.includes(`参考了${first.name}的回复`), 'A stopped member did not provide a reply');
          await page.reload();
          await message.waitFor();
          assert((await message.locator('.message-label').innerText()).includes(expected), 'Correct state survives reload');
          // Keep the evidence label clear of the sticky header, including when the phone follows the latest reply.
          await message.locator('.message-label').evaluate(element => element.scrollIntoView({ block: 'center' }));
          entry.horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          assert.equal(entry.horizontalOverflow, 0);
          assert.deepEqual(errors, []);
          entry.passed = true;
        } catch (error) {
          entry.passed = false;
          entry.error = String(error);
          report.failures.push({ viewport: viewportName, name, error: entry.error });
        }
        await page.screenshot({ path: join(outDir, `${viewportName}-${name}.png`), animations: 'disabled' });
        report.cases.push(entry);
        console.log(JSON.stringify(entry));
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  await server?.close();
  await app?.close();
  await rm(dataDir, { recursive: true, force: true });
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(outDir, 'group-reference.json'), `${JSON.stringify(report, null, 2)}\n`);
}
if (report.failures.length) process.exitCode = 1;
