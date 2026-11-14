import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// R7-02 direction C (branch): a reply's 动态 card shows each item with its source, and its two buttons start a quoted
// message without sending anything. Seed: seed.mts, then seed-digest.mts <dir>, whose JSON is the first argument.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = {};
const failures = [];
for (const [name, width, height] of [['1280', 1280, 800], ['1920', 1920, 1080], ['375', 375, 812]]) {
  const page = await (await browser.newContext({
    viewport: { width, height }, reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'],
  })).newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(botId => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    if (!localStorage.getItem('dailybot.selected')) localStorage.setItem('dailybot.selected', botId);
  }, seed.botId);
  await page.goto(base);
  await page.locator('.digest-card').waitFor();
  await page.locator('.digest-card').scrollIntoViewIfNeeded();
  const items = await page.locator('.digest-item .digest-title').allInnerTexts();
  const sources = await page.locator('.digest-source').allInnerTexts();
  const basis = await page.locator('.digest-basis').innerText();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.screenshot({ path: `${out}/digest-${name}.png` });
  // What is already typed stays; each button adds its line after it.
  await page.fill('#chat-composer', '先说一句');
  await page.locator('.digest-item').nth(1).getByRole('button', { name: /^少一点这类/u }).click();
  const draft = await page.locator('#chat-composer').inputValue();
  const focused = await page.evaluate(() => document.activeElement?.id ?? '');
  const quoted = await page.locator('.composer-quote').isVisible();
  const asked = await (await fetch(`${base}/api/bots/${seed.botId}/chat`)).json();
  results[name] = { items, sources, basis, overflow, draft, focused, quoted, messages: asked.messages.length, errors };
  if (items.length !== 2 || !sources[0]?.includes('本次读过原文') || !sources[1]?.includes('转述 · 未核实')
    || basis !== '按 10/24 的偏好生成' || overflow > 0
    || !quoted || focused !== 'chat-composer'
    || draft !== '先说一句\n以后动态里少一点「Agent 实践」这类内容' || errors.length) {
    failures.push(name);
  }
  if (name === '1280') {
    await page.screenshot({ path: `${out}/digest-less-like-1280.png` });
    const save = await fetch(`${base}/api/tasks/${seed.taskId}/deliverable`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ saved: true }),
    });
    if (!save.ok) throw new Error(`Save result: ${save.status}`);
    const { deliverable } = await save.json();
    const detailResponse = await fetch(`${base}/api/deliverables/${deliverable.id}`);
    if (!detailResponse.ok) throw new Error(`Result detail: ${detailResponse.status}`);
    const detail = await detailResponse.json();
    const libraryResponse = await fetch(`${base}/api/bots/${seed.botId}/library/from-result`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ taskId: seed.taskId }),
    });
    if (!libraryResponse.ok) throw new Error(`Save to Library: ${libraryResponse.status}`);
    const note = await libraryResponse.json();
    await page.reload();
    await page.locator(`#task-message-${seed.taskId}-assistant .page-card-open`).waitFor();
    await page.locator('.rail-results').click();
    const entry = page.getByRole('region', { name: '已保存成果', exact: true })
      .locator('.result-entry').filter({ hasText: deliverable.title });
    await entry.locator('.result-review-link').click();
    const history = page.locator('.side-panel');
    await history.getByRole('button', { name: '复制全文', exact: true }).click();
    await history.getByRole('button', { name: /^已复制/u }).waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    await history.getByRole('button', { name: '关闭面板', exact: true }).click();
    await page.locator(`#task-message-${seed.taskId}-assistant .page-card-open`).click();
    await page.locator('.page-stage').waitFor();
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: '下载 HTML' }).click();
    const download = await downloadPromise;
    const file = `${out}/digest-result.html`;
    await download.saveAs(file);
    const html = readFileSync(file, 'utf8');
    const taskResponse = await fetch(`${base}/api/tasks/${seed.taskId}`);
    if (!taskResponse.ok) throw new Error(`Task: ${taskResponse.status}`);
    const task = await taskResponse.json();
    results.resultBodies = {
      copyMatches: copied === detail.response, libraryMatches: note.content === detail.response,
      htmlHasItems: task.digest.every(item => [item.body, item.why, item.source.url].every(value => html.includes(value))),
    };
    if (!Object.values(results.resultBodies).every(Boolean)) failures.push('result-bodies');
  }
  // These runs have no assistant reply. Their saved items remain visible, with no successful result actions.
  await page.evaluate(botId => localStorage.setItem('dailybot.selected', botId), seed.fallbackBotId);
  await page.reload();
  await page.locator('.digest-card').nth(1).waitFor();
  const fallback = {
    cards: await page.locator('.digest-card').count(),
    failed: await page.getByText('动态已保存 · 回复失败', { exact: true }).count(),
    cancelled: await page.getByText('动态已保存 · 已停止', { exact: true }).count(),
    download: await page.getByText('下载 Markdown', { exact: true }).count(),
  };
  const fallbackOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  results[name].fallback = { ...fallback, overflow: fallbackOverflow };
  await page.locator('.digest-card').last().scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${out}/digest-fallback-${name}.png` });
  if (fallback.cards !== 2 || fallback.failed !== 1 || fallback.cancelled !== 1 || fallback.download !== 0 || fallbackOverflow > 0) {
    failures.push(`fallback-${name}`);
  }
  await page.context().close();
}
// The buttons only fill the composer: nothing was sent.
results.sentNothing = ['1280', '1920', '375'].every(name => results[name].messages === results['1280'].messages);
if (!results.sentNothing) failures.push('sent');
// Submit one actual discussion, then inspect the host-frozen quote and the HTTP request's selected index.
const discussion = await (await browser.newContext()).newPage();
await discussion.goto(base);
await discussion.evaluate(botId => {
  localStorage.setItem('dailybot.onboarding.completed', 'true');
  localStorage.setItem('dailybot.selected', botId);
}, seed.botId);
await discussion.reload();
await discussion.locator('.digest-item').nth(1).getByRole('button', { name: /^讨论这一条/u }).click();
const posted = discussion.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/messages'));
const received = discussion.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/messages'));
await discussion.locator('#chat-composer').press('Enter');
const request = (await posted).postDataJSON();
const response = await received;
if (!response.ok()) throw new Error(`Discuss item: ${response.status()}`);
const admitted = await response.json();
results.discussion = {
  selected: request.digestItemIndex, sourceMessage: request.quoteMessageId,
  frozen: admitted.quote,
};
if (request.digestItemIndex !== 1 || admitted.quote?.digestItemIndex !== 1
  || !admitted.quote.content.includes('作者记录了三周里代理提交被退回的比例和原因。')
  || !admitted.quote.content.includes('https://example.com/blog/agent-review')
  || admitted.quote.content.includes('新版本把')) failures.push('discussion');
await discussion.context().close();
await browser.close();
writeFileSync(`${out}/digest-e2e.json`, `${JSON.stringify({ results, failures }, null, 2)}\n`);
console.log(JSON.stringify({ failures }));
if (failures.length) process.exit(1);
