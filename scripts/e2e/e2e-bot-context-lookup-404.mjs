import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base), 'Use an isolated loopback Faux host');
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const DEADLINE_MS = 15000;
const POLL_MS = 25;
const report = { synthetic: true, realProductHttp: true,
  sourceSha256: createHash('sha256').update(readFileSync(join(import.meta.dirname, '../../web/src/App.tsx'))).digest('hex'),
  cases: [], failures: [], errors: [] };
async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    if (await read()) return;
    await new Promise(accept => setTimeout(accept, POLL_MS));
  }
  throw new Error(`Timed out: ${label}`);
}
async function api(path, body) {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert(response.ok, `${path}: ${response.status}`);
  return response.json();
}
assert.equal((await api('/api/status')).mode, 'simulation');
const createBot = async name => (await api('/api/bots', { name, purpose: '只使用合成资料', requestId: randomUUID() })).bot;
const browser = await chromium.launch();
async function choose(page, bot) {
  if (await page.locator('.mobile-menu').isVisible()) await page.locator('.mobile-menu').click();
  await page.locator(`.bot-item[data-bot-id="${bot.botId}"]`).click();
  await page.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
}
async function rendered(page) {
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
}
async function settled(taskId) {
  await until(async () => !['queued', 'running'].includes((await api(`/api/tasks/${taskId}`)).status), taskId);
}
try {
  for (const { withNewPending, revisit } of [
    { withNewPending: false, revisit: true },
    { withNewPending: true, revisit: true },
    { withNewPending: true, revisit: false },
  ]) {
    const bot = await createBot('404归属原助手');
    const other = await createBot('404归属接手助手');
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    await context.addInitScript(id => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      if (!localStorage.getItem('dailybot.selected')) localStorage.setItem('dailybot.selected', id);
    }, bot.botId);
    let release;
    const allowed = new Promise(accept => { release = accept; });
    try {
      await page.goto(base);
      await page.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
      let oldPosts = 0;
      await page.route(new RegExp(`/api/bots/${bot.botId}/messages$`), async route => {
        oldPosts++;
        if (oldPosts === 1) return route.abort('failed');
        return route.fallback();
      });
      let ready;
      const captured = new Promise(accept => { ready = accept; });
      let finished;
      const done = new Promise(accept => { finished = accept; });
      await page.route(new RegExp(`/api/bots/${bot.botId}/messages/requests/`), async route => {
        const response = await route.fetch();
        assert.equal(response.status(), 404, 'W1 was not admitted on the real host');
        ready();
        await allowed;
        await route.fulfill({ response });
        finished();
      });
      await page.locator('#chat-composer').fill('W1未到达宿主的原请求');
      await page.locator('#chat-composer').press('Enter');
      await page.locator('.error-banner').waitFor();
      await page.locator('#chat-composer').fill('旧访问等待核对的替代草稿');
      await page.locator('#chat-composer').press('Enter');
      await captured;
      if (revisit) {
        await choose(page, other);
        await choose(page, bot);
      }
      const pendingKey = `dailybot.pending.${bot.botId}`;
      let second;
      let secondTask;
      let secondRequest;
      let before;
      if (withNewPending) {
        second = await context.newPage();
        second.on('pageerror', error => report.errors.push(error.message));
        await second.goto(base);
        await second.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
        await second.route(new RegExp(`/api/bots/${bot.botId}/messages$`), async route => {
          secondRequest = route.request().postDataJSON();
          const response = await route.fetch();
          assert.equal(response.status(), 202);
          secondTask = (await response.json()).taskId;
          await route.abort('failed');
        });
        await second.locator('#chat-composer').fill('W2新访问真正提交的任务');
        await second.locator('#chat-composer').press('Enter');
        await until(() => secondTask !== undefined, 'W2 really admitted after its own real 404');
        await settled(secondTask);
        before = await second.evaluate(key => localStorage.getItem(key), pendingKey);
      } else before = await page.evaluate(key => localStorage.getItem(key), pendingKey);
      await page.bringToFront();
      release();
      await done;
      await rendered(page);
      await until(async () => !await page.locator('#chat-composer').isDisabled(), 'original send finishes');
      const after = await page.evaluate(key => localStorage.getItem(key), pendingKey);
      const tasksAfterOld = (await api(`/api/bots/${bot.botId}/chat`)).tasks;
      const result = { name: withNewPending ? `old-404-new-pending-${revisit ? 'ABA' : 'same-visit'}` : 'old-404-after-ABA',
        oldPosts, before, after, tasksAfterOld: tasksAfterOld.length };
      if (oldPosts !== 1 || before !== after || tasksAfterOld.length !== Number(withNewPending)) {
        report.failures.push(result.name);
      }
      if (second) {
        await second.unrouteAll({ behavior: 'wait' });
        await second.bringToFront();
        await second.reload();
        await second.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
        await second.locator('#chat-composer').fill('W2新访问真正提交的任务');
        const received = second.waitForResponse(response => response.url().endsWith(`/api/bots/${bot.botId}/messages`)
          && response.request().method() === 'POST');
        await second.locator('#chat-composer').press('Enter');
        const response = await received;
        assert.equal(response.status(), 202);
        const retried = await response.json();
        await settled(retried.taskId);
        Object.assign(result, { secondTask, retryTask: retried.taskId,
          secondRequestId: secondRequest.requestId, retryRequestId: response.request().postDataJSON().requestId,
          tasksAfterRetry: (await api(`/api/bots/${bot.botId}/chat`)).tasks.length });
        if (retried.taskId !== secondTask || result.retryRequestId !== secondRequest.requestId || result.tasksAfterRetry !== 1) {
          report.failures.push(`${result.name}:reload-retry`);
        }
      }
      report.cases.push(result);
    } finally {
      release();
      await context.close();
    }
  }
  {
    const bot = await createBot('当前访问本人404恢复');
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    try {
      await context.addInitScript(id => {
        localStorage.setItem('dailybot.onboarding.completed', 'true');
        localStorage.setItem('dailybot.selected', id);
      }, bot.botId);
      await page.goto(base);
      await page.locator('.bot-heading').filter({ hasText: bot.name }).waitFor();
      await page.route(new RegExp(`/api/bots/${bot.botId}/messages$`), route => route.abort('failed'), { times: 1 });
      await page.locator('#chat-composer').fill('未到达宿主的原请求');
      await page.locator('#chat-composer').press('Enter');
      await page.locator('.error-banner').waitFor();
      await until(async () => !await page.locator('#chat-composer').isDisabled(), 'first send finishes');
      const pendingKey = `dailybot.pending.${bot.botId}`;
      const original = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), pendingKey);
      const checked = page.waitForResponse(response => response.url().includes(`/api/bots/${bot.botId}/messages/requests/`));
      const received = page.waitForResponse(response => response.request().method() === 'POST'
        && response.url().endsWith(`/api/bots/${bot.botId}/messages`));
      const content = '当前访问明确提交的新草稿';
      await page.locator('#chat-composer').fill(content);
      await page.locator('#chat-composer').press('Enter');
      assert.equal((await checked).status(), 404, 'The owned request really was not admitted');
      const response = await received;
      assert.equal(response.status(), 202);
      const task = await response.json();
      await settled(task.taskId);
      await until(async () => !await page.locator('#chat-composer').isDisabled(), 'replacement finishes');
      const tasks = (await api(`/api/bots/${bot.botId}/chat`)).tasks;
      const pending = await page.evaluate(key => localStorage.getItem(key), pendingKey);
      const requestId = response.request().postDataJSON().requestId;
      const result = { name: 'current-owned-404-allows-new-admission', tasks: tasks.length, prompt: task.prompt,
        requestId, originalId: original.id, pending, draft: await page.locator('#chat-composer').inputValue() };
      report.cases.push(result);
      if (tasks.length !== 1 || task.prompt !== content || pending !== null || result.draft || requestId === original.id) {
        report.failures.push(result.name);
      }
    } finally { await context.close(); }
  }
} catch (error) {
  report.errors.push(error instanceof Error ? error.message : String(error));
} finally {
  await browser.close();
  writeFileSync(join(out, 'bot-context-lookup-404-e2e.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
