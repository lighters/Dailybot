import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// G10 B1: a request named three assistants and ended after the first; the chat names the two that never started.
const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const READ_TIMEOUT_MS = 5000;
assert(/^http:\/\/127\.0\.0\.1:\d+$/u.test(base), `DAILYBOT_E2E_BASE must be loopback HTTP: ${base}`);
assert(seed?.main && seed?.parent && seed?.child && Array.isArray(seed?.named) && seed.named.length === 3, 'seed metadata incomplete');
mkdirSync(out, { recursive: true });

async function apiJson(path) {
  const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
  assert.equal(response.status, 200, `${path}: expected HTTP 200, got ${response.status}`);
  return response.json();
}

const status = await apiJson('/api/status');
assert.equal(status.mode, 'simulation');
const parentTask = await apiJson(`/api/tasks/${seed.parent}`);
assert.equal(parentTask.taskId, seed.parent);
assert.equal(parentTask.botId, seed.main);
assert.equal(parentTask.status, 'failed');
assert.equal(parentTask.error, '合成：这次回复没有完成');
assert.deepEqual(parentTask.plannedDelegations, seed.named.map(bot => ({ botId: bot.botId, botName: bot.name })));
assert.deepEqual(parentTask.delegations, [{ childTaskId: seed.child, botId: seed.named[0].botId, botName: seed.named[0].name }]);

const childTask = await apiJson(`/api/tasks/${seed.child}`);
assert.equal(childTask.taskId, seed.child);
assert.equal(childTask.parentTaskId, seed.parent);
assert.equal(childTask.botId, seed.named[0].botId);
assert.equal(childTask.origin, 'delegation');
assert.equal(childTask.status, 'succeeded');
assert.equal(childTask.response, '合成资料要点：两项决定、三项待办。');

const beforeChat = await apiJson(`/api/bots/${seed.main}/chat?limit=50`);
const chatParent = beforeChat.tasks.find(task => task.taskId === seed.parent);
assert(chatParent, 'parent task missing from main chat API');
assert.equal(chatParent.status, 'failed');
const parentChildren = (beforeChat.delegatedTasks ?? []).filter(task => task.parentTaskId === seed.parent);
assert.equal(parentChildren.length, 1);
assert.equal(parentChildren[0].taskId, seed.child);
assert.equal(parentChildren[0].status, 'succeeded');

const firstBotChat = await apiJson(`/api/bots/${seed.named[0].botId}/chat?limit=50`);
assert.equal(firstBotChat.tasks.length, 1);
assert.equal(firstBotChat.tasks[0].taskId, seed.child);
assert.equal(firstBotChat.tasks[0].status, 'succeeded');
for (const unstarted of seed.named.slice(1)) {
  const botChat = await apiJson(`/api/bots/${unstarted.botId}/chat?limit=50`);
  assert.equal(botChat.tasks.length, 0, `${unstarted.name} should have no child tasks`);
  assert.equal(botChat.messages.length, 0, `${unstarted.name} should have no handed messages`);
}

const expectedQueue = `没有开始：${seed.named.slice(1).map(bot => bot.name).join('、')}`;
const results = {};
const failures = [];
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
try {
  for (const [name, width, height] of [['desktop', 1280, 720], ['wide', 1920, 1080], ['phone', 375, 812]]) {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [];
    const httpErrors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', res => {
      if (res.url().startsWith(`${base}/api/`) && res.status() >= 400) {
        httpErrors.push(`${res.status()} ${new URL(res.url()).pathname}`);
      }
    });
    page.on('requestfailed', req => {
      if (req.url().startsWith(`${base}/api/`) && new URL(req.url()).pathname !== '/api/events') {
        httpErrors.push(`FAILED ${new URL(req.url()).pathname}: ${req.failure()?.errorText ?? 'unknown'}`);
      }
    });
    await page.addInitScript(main => {
      localStorage.setItem('dailybot.onboarding.completed', 'true');
      localStorage.setItem('dailybot.selected', main);
    }, seed.main);
    await page.goto(base);

    const parentMessage = page.locator(`#task-message-${seed.parent}-user`);
    await parentMessage.waitFor({ state: 'visible' });
    const card = parentMessage.locator('.delegation-card');
    const queue = parentMessage.locator('.delegation-queue');
    const notice = parentMessage.locator('.failed-task-notice[role="status"]');
    await card.waitFor({ state: 'visible' });
    assert.equal(await card.count(), 1);
    await queue.waitFor({ state: 'visible' });
    await notice.waitFor({ state: 'visible' });
    await parentMessage.evaluate(node => node.scrollIntoView({ block: 'start' }));
    await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));

    const parentCount = await parentMessage.count();
    const cardCount = await card.count();
    const queueCount = await queue.count();
    const promptText = await parentMessage.locator('.message-body').innerText();
    const cardAria = await card.getAttribute('aria-label');
    const openAria = await card.locator('button.delegation-open').getAttribute('aria-label');
    const cardStatus = (await card.locator('[role="status"]').innerText()).trim();
    const summaryText = (await card.locator('details.delegation-result summary').innerText()).trim();
    const detailText = (await card.locator('details.delegation-result').textContent()) ?? '';
    const text = (await queue.innerText()).trim();
    const noticeText = (await notice.innerText()).trim();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await page.screenshot({ path: join(out, `delegation-queue-${name}-20261022.png`) });
    const checks = {
      exactParent: parentCount === 1 && promptText.includes(seed.prompt),
      singleCard: cardCount === 1 && queueCount === 1,
      boundChild: cardAria === `交给 ${seed.named[0].name} 的协作任务`
        && openAria === `打开「${seed.named[0].name}」的独立聊天`
        && cardStatus.includes('已完成，成果已保存')
        && summaryText === `查看「${seed.named[0].name}」的成果`
        && detailText.includes(childTask.response),
      queueText: text === expectedQueue,
      parentFailedNotice: noticeText.includes(`任务已交给「${seed.named[0].name}」`) && noticeText.includes('汇总回复没有生成'),
      noOverflow: overflow <= 0,
      noErrors: errors.length === 0 && httpErrors.length === 0,
    };
    results[name] = { text, cards: cardCount, cardStatus, noticeText, overflow, errors, httpErrors, checks };
    if (Object.values(checks).some(ok => !ok)) failures.push(name);
    await context.close();
  }
} finally {
  await browser.close();
}

const afterParent = await apiJson(`/api/tasks/${seed.parent}`);
const afterChat = await apiJson(`/api/bots/${seed.main}/chat?limit=50`);
assert.equal(afterParent.status, 'failed');
assert.deepEqual(afterParent.plannedDelegations, parentTask.plannedDelegations);
assert.deepEqual(afterParent.delegations, parentTask.delegations);
assert.deepEqual(afterChat.tasks.map(task => task.taskId).sort(), beforeChat.tasks.map(task => task.taskId).sort());
assert.deepEqual((afterChat.delegatedTasks ?? []).filter(task => task.parentTaskId === seed.parent).map(task => task.taskId), [seed.child]);
assert.equal((await apiJson('/api/status')).liveRequests, status.liveRequests, 'browsing must not reserve model calls');

const report = {
  api: {
    parent: seed.parent,
    child: seed.child,
    plannedOrder: seed.named.map(bot => bot.name),
    unstarted: seed.named.slice(1).map(bot => bot.botId),
  },
  results,
  failures,
};
writeFileSync(join(out, 'delegation-queue-e2e-20261022.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report));
if (failures.length) process.exit(1);
