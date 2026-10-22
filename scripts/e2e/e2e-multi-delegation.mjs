import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// G10 B1: one message names two assistants; each gets its own card in the main chat, in the order named.
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const marker = Math.random().toString(36).slice(2, 7);
const prompt = `让会议助手整理今天的合成会议纪要（${marker}），再让研究助手核对其中的风险`;
const browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
const results = { prompt, widths: {} };
const failures = [];

async function page(viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', error => errors.push(error.message));
  p.on('console', message => message.type() === 'error' && errors.push(message.text()));
  await p.addInitScript(main => {
    localStorage.setItem('dailybot.onboarding.completed', 'true');
    localStorage.setItem('dailybot.selected', main);
  }, seed.main);
  return { p, errors };
}

async function parentTask() {
  for (let i = 0; i < 80; i++) {
    const chat = await (await fetch(`${base}/api/bots/${seed.main}/chat`)).json();
    const task = chat.tasks.find(t => t.prompt === prompt);
    if (task && ['succeeded', 'failed', 'cancelled'].includes(task.status)) return { task, chat };
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('parent task did not settle');
}

const desktop = await page({ width: 1280, height: 720 });
await desktop.p.goto(base);
await desktop.p.waitForSelector('#chat-composer');
await desktop.p.fill('#chat-composer', prompt);
await desktop.p.click('.composer-bottom > button');
const { task, chat } = await parentTask();
results.parent = { status: task.status, delegations: task.delegations?.map(d => d.botName) };
results.children = chat.delegatedTasks
  .filter(child => child.parentTaskId === task.taskId)
  .map(child => ({ bot: child.botSnapshot.name, prompt: child.prompt, status: child.status, prior: child.priorDelegations?.length ?? 0 }));
if (task.status !== 'succeeded') failures.push(`parent ${task.status}`);
if (results.children.map(c => c.bot).join() !== '会议助手,研究助手') failures.push('children order');

const viewports = [
  ['desktop', { width: 1280, height: 720 }],
  ['wide', { width: 1920, height: 1080 }],
  ['mobile', { width: 375, height: 812 }],
];
for (const [name, viewport] of viewports) {
  const view = name === 'desktop' ? desktop : await page(viewport);
  await view.p.goto(base);
  await view.p.waitForSelector('.delegation-card');
  const cards = view.p.locator('.delegation-card');
  // The first shot keeps the request and both cards in view.
  await view.p.locator(`.message:has-text("${marker}")`).first().evaluate(node => node.scrollIntoView({ block: 'start' }));
  await view.p.waitForTimeout(300);
  const labels = await cards.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
  const overflow = await view.p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await view.p.screenshot({ path: `${out}/multi-delegation-${name}-20261021.png` });
  await cards.last().locator('summary').click();
  await view.p.waitForTimeout(200);
  await cards.last().scrollIntoViewIfNeeded();
  await view.p.screenshot({ path: `${out}/multi-delegation-${name}-open-20261021.png` });
  const ours = labels.filter(label => label.includes('会议助手') || label.includes('研究助手'));
  results.widths[name] = { cards: labels, overflow, errors: view.errors };
  if (!ours.includes('交给 会议助手 的协作任务') || !ours.includes('交给 研究助手 的协作任务')) failures.push(`${name}: cards ${labels}`);
  if (overflow > 0) failures.push(`${name}: horizontal scroll ${overflow}`);
  if (view.errors.length) failures.push(`${name}: console ${view.errors.join(' | ')}`);
}

await browser.close();
results.failures = failures;
writeFileSync(`${out}/multi-delegation-e2e-20261021.json`, `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
if (failures.length) process.exit(1);
