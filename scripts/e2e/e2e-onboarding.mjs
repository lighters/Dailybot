// Real-work onboarding E2E against isolated host + synthetic providers (e.g. connect-model-host.mts).
// Usage in coordinator run.mts: 'e2e-onboarding.mjs': { outOnly: true, noSeed: true, host: 'connect-model-host.mts' }
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const out = process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE;
const playwrightPkg = process.env.DAILYBOT_E2E_PLAYWRIGHT || 'playwright-core';
const executablePath = process.env.DAILYBOT_E2E_CHROME || undefined;
if (!out || !base) throw new Error('Expected output directory and DAILYBOT_E2E_BASE');
mkdirSync(out, { recursive: true });
const require = createRequire(import.meta.url);
const { chromium } = require(playwrightPkg);

const DEADLINE_MS = 15000;
const POLL_MS = 25;

function check(condition, label) {
  if (!condition) throw new Error(label);
  console.log(`PASS: ${label}`);
}

async function until(read, label) {
  const deadline = Date.now() + DEADLINE_MS;
  while (!await read()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await new Promise(accept => setTimeout(accept, POLL_MS));
  }
}

async function apiJson(path, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(
    `${base}${path}`,
    body === undefined
      ? { method }
      : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
  );
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${path}`);
  return response.json();
}

async function assertResponsiveLayouts(page, tag) {
  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 667 : 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    check(!overflow, `${tag} (${width}px): no horizontal overflow`);
    await page.screenshot({ path: join(out, `${tag}-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const mainBot = (await apiJson('/api/bots')).bots.find(bot => bot.isMain);
  check(Boolean(mainBot), 'host exposes its real main assistant identity');
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  const postLog = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/(messages|retry-simulation)(\?|$)/u.test(request.url())) {
      postLog.push(request.url());
    }
  });

  // 1. First run: unconfigured host shows exact concise welcome and hides simulation strip.
  await page.goto(base);
  await page.locator('h1', { hasText: '让 Daily 开始为你工作' }).waitFor();
  check(
    (await page.textContent('.welcome-onboarding-body'))?.trim() === '整理资料、持续跟进，把结果带回这里。',
    'first-run welcome body matches approved copy',
  );
  check((await page.getByRole('button', { name: '连接模型服务', exact: true }).count()) === 1, 'single 连接模型服务 button visible');
  check((await page.getByRole('button', { name: '先用模拟模式看看', exact: true }).count()) === 0, 'no fake simulation button');
  check((await page.locator('.simulation-strip').count()) === 0, 'no simulation strip in normal client');
  await assertResponsiveLayouts(page, 'onboarding-welcome-light');

  // Dark mode welcome verification.
  await page.locator('button[aria-label^="账户"]').click();
  await page.getByRole('menuitem', { name: '切换深色' }).click();
  await page.locator(':root[data-theme="dark"]').waitFor();
  await assertResponsiveLayouts(page, 'onboarding-welcome-dark');
  await page.locator('button[aria-label^="账户"]').click();
  await page.getByRole('menuitem', { name: '切换浅色' }).click();

  // 2. Skip persists across reload; bot & group creation stays free of model modals.
  await page.getByRole('button', { name: '稍后设置', exact: true }).click();
  await page.locator('h1', { hasText: '今天，想推进哪件事？' }).waitFor();
  check((await page.getByRole('button', { name: '连接模型服务', exact: true }).count()) === 0, 'no duplicate connect button after skip');
  await page.reload();
  await page.locator('h1', { hasText: '今天，想推进哪件事？' }).waitFor();
  check(true, 'skip state survives reload');

  await page.locator('button[aria-label="新建"]').click();
  await page.getByRole('menuitem', { name: /新建助手/u }).click();
  await page.getByLabel('名字').fill('调研助手');
  await page.getByLabel('它负责什么').fill('整理参考材料与要点');
  await page.getByRole('button', { name: '创建并开始聊天' }).click();
  await page.locator('h1', { hasText: '我是 调研助手' }).waitFor();
  check((await page.locator('.settings-dialog').count()) === 0, 'creating assistant does not pop model modal');

  await page.locator('button[aria-label="新建"]').click();
  await page.getByRole('menuitem', { name: /新建群聊/u }).click();
  await page.getByLabel('群名').fill('协作小组');
  await page.locator('label.group-pick-row', { hasText: '调研助手' }).locator('input[type="checkbox"]').check();
  await page.getByRole('button', { name: '创建群聊' }).click();
  await page.locator('.conversation-identity strong', { hasText: '协作小组' }).waitFor();

  // 3. Single chat composer interception: cancel, back, failed key keeps input, draft + attachment intact.
  await page.locator(`.bot-item[data-bot-id="${mainBot.botId}"]`).click();
  await page.locator('input.library-file-input[aria-label="选择要添加的资料文件"]').setInputFiles({
    name: 'brief.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('合成参考材料内容\n', 'utf8'),
  });
  await page.locator('.attachment-chips li', { hasText: 'brief.txt' }).waitFor();
  await page.locator('#chat-composer').fill('请结合附件整理今天的三点行动项');
  await page.locator('button[aria-label="发送消息"]').click();
  await page.locator('#settings-section-title', { hasText: /^模型服务$/u }).waitFor();
  await page.locator('.model-return-notice', { hasText: '连接后返回这里发送' }).waitFor();
  check(postLog.length === 0, 'unconfigured composer send did not POST message');

  // Cancel back to composer -> draft and attachment preserved.
  await page.locator('.settings-close').click();
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  check(
    (await page.locator('#chat-composer').inputValue()) === '请结合附件整理今天的三点行动项',
    'single chat draft stays intact after closing Settings',
  );
  check((await page.locator('.attachment-chips li', { hasText: 'brief.txt' }).count()) === 1, 'attachment kept after cancel');

  // Failed API key validation preserves input and shows inline alert; back keeps Settings open cleanly.
  await page.locator('button[aria-label="发送消息"]').click();
  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.locator('.settings-back-button').click();
  await page.locator('#settings-section-title', { hasText: /^模型服务$/u }).waitFor();
  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.getByText('填写 API key', { exact: true }).click();
  const keyInput = page.locator('.api-key-form input');
  await keyInput.fill('synthetic-invalid-401');
  await page.getByRole('button', { name: '连接并验证', exact: true }).click();
  await page.locator('.settings-pane [role="alert"]').waitFor();
  check((await keyInput.inputValue()) === 'synthetic-invalid-401', 'failed verification preserves key input');
  await page.locator('.settings-close').click();
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });

  // 4. Historical simulation message retains marker in unconfigured workspace.
  await page.route('**/api/bots/*/chat*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.tasks = [
      {
        taskId: 't-hist-sim',
        runId: 'r-hist-sim',
        botId: data.bot.botId,
        prompt: '旧的模拟消息',
        status: 'succeeded',
        phase: '模拟回复已保存',
        revision: 1,
        history: [],
        maxRequests: 1,
        delayMs: 0,
        botSnapshot: data.bot,
        createdAt: '2026-10-28T00:00:00Z',
        updatedAt: '2026-10-28T00:00:01Z',
      },
      ...(data.tasks ?? []),
    ];
    data.messages = [
      {
        id: 'm-hist-u',
        botId: data.bot.botId,
        taskId: 't-hist-sim',
        role: 'user',
        content: '旧的模拟消息',
        createdAt: '2026-10-28T00:00:00Z',
      },
      {
        id: 'm-hist-a',
        botId: data.bot.botId,
        taskId: 't-hist-sim',
        role: 'assistant',
        content: '（模拟回复）历史测试输出',
        createdAt: '2026-10-28T00:00:01Z',
      },
      ...(data.messages ?? []),
    ];
    await route.fulfill({ response, json: data });
  });
  await page.reload();
  await page.locator('.message-simulated-badge', { hasText: '模拟回复' }).waitFor();
  await page.unrouteAll({ behavior: 'wait' });

  // 5. Group chat send interception + delayed verification switch check + owned return with no auto-POST.
  await page.getByRole('button', { name: /^打开群聊 协作小组，/u }).click();
  const groupComposer = page.locator('.group-conversation textarea');
  await groupComposer.fill('@调研');
  await page.locator('.mention-picker [role="option"]').filter({ hasText: '调研助手' }).click();
  await groupComposer.pressSequentially('请结合材料列出风险');
  await page.locator('.group-conversation button[aria-label="发送消息"]').click();
  await page.locator('.model-return-notice', { hasText: '连接后返回这里发送' }).waitFor();
  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.getByText('填写 API key', { exact: true }).click();
  await page.locator('.api-key-form input').fill('synthetic-held-valid');
  await page.getByRole('button', { name: '连接并验证', exact: true }).click();
  await until(async () => (await apiJson('/__e2e/state')).held === true, 'held verification in flight');

  // User closes Settings and switches to 调研助手 before delayed callback finishes.
  await page.locator('.settings-close').click();
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: /^打开 调研助手，/u }).click();
  await page.locator('h1', { hasText: '我是 调研助手' }).waitFor();
  await apiJson('/__e2e/release', {});
  await until(
    async () => !(await apiJson('/__e2e/state')).held,
    'cancelled verification finishes after its held response is released',
  );
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
  await page.locator('h1', { hasText: '我是 调研助手' }).waitFor();
  check((await apiJson('/api/status')).mode === 'unconfigured', 'cancelled verification never saves its key');
  check(postLog.length === 0, 'delayed connection after switch does not hijack or auto-POST');
  await page.getByRole('button', { name: /^打开群聊 协作小组，/u }).click();
  check((await page.locator('#chat-composer').inputValue()).includes('@调研助手 请结合材料列出风险'),
    'group mention and draft survive cancelled connection and conversation switching');

  // 6. Disconnect and test owned composer return -> zero automatic POST -> user explicitly sends with attachment.
  await apiJson('/api/models/connections/deepseek', undefined, 'DELETE');
  await page.locator(`.bot-item[data-bot-id="${mainBot.botId}"]`).click();
  await page.locator('.attachment-chips li', { hasText: 'brief.txt' }).waitFor();
  await page.locator('#chat-composer').fill('连接好后手动发出的第一条真实消息');
  await page.locator('button[aria-label="发送消息"]').click();
  await page.locator('.model-return-notice', { hasText: '连接后返回这里发送' }).waitFor();
  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.getByText('填写 API key', { exact: true }).click();
  await page.locator('.api-key-form input').fill('synthetic-valid');
  await page.getByRole('button', { name: '连接并验证', exact: true }).click();
  await page.locator('.connect-toast', { hasText: '模型已连接，可以发送了' }).waitFor();
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  check(
    (await page.locator('#chat-composer').inputValue()) === '连接好后手动发出的第一条真实消息',
    'owned return restores composer with draft intact',
  );
  check(
    (await page.locator('.attachment-chips li', { hasText: 'brief.txt' }).count()) === 1,
    'owned return keeps attached file intact',
  );
  check(postLog.length === 0 && (await apiJson('/__e2e/state')).answers === 0, 'successful connection NEVER auto-POSTs draft or retry');

  await assertResponsiveLayouts(page, 'onboarding-connected');
  await page.locator('button[aria-label="发送消息"]').click();
  await page.locator('.message.assistant', { hasText: '离线合成验收回复' }).waitFor();
  check(postLog.length === 1 && (await apiJson('/__e2e/state')).answers === 1, 'explicit manual send creates one real POST');
  const helperBot = (await apiJson('/api/bots')).bots.find(bot => bot.name === '调研助手');
  const group = (await apiJson('/api/groups')).groups.find(item => item.group.name === '协作小组').group;
  for (const kind of ['single', 'group']) {
    if (kind === 'group') {
      await apiJson('/api/models/connections/deepseek/api-key', { key: 'synthetic-valid', verify: true });
      await page.reload();
      await page.getByRole('button', { name: /^打开群聊 协作小组，/u }).click();
    }
    const path = kind === 'single' ? `/api/bots/${mainBot.botId}/messages` : `/api/groups/${group.groupId}/messages`;
    const chatPath = kind === 'single' ? `/api/bots/${mainBot.botId}/chat` : `/api/groups/${group.groupId}/chat`;
    const beforeTasks = (await apiJson(chatPath)).tasks.map(task => task.taskId).sort();
    let release;
    let captured;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { captured = resolve; });
    await page.route(`**${path}`, async route => {
      captured();
      await gate;
      await route.continue();
    });
    await page.locator('#chat-composer').fill(`合成迟到拒绝 ${kind}`);
    const refused = page.waitForResponse(response => response.url() === base + path && response.request().method() === 'POST');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await started;
    await page.locator(`.bot-item[data-bot-id="${helperBot.botId}"]`).click();
    await page.locator('.bot-heading strong', { hasText: '调研助手' }).waitFor();
    await apiJson('/api/models/connections/deepseek', undefined, 'DELETE');
    release();
    const response = await refused;
    check(response.status() === 409 && (await response.json()).code === 'MODEL_NOT_CONNECTED', `${kind}: exact refusal`);
    await response.finished();
    await page.unrouteAll({ behavior: 'wait' });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    check(await page.locator('.settings-dialog').count() === 0, `${kind}: late refusal never opens settings in another chat`);
    check(JSON.stringify((await apiJson(chatPath)).tasks.map(task => task.taskId).sort()) === JSON.stringify(beforeTasks),
      `${kind}: late refusal admits no task`);
  }
  await page.locator('#chat-composer').fill('合成设置重新打开保护');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await page.getByRole('button', { name: '添加服务', exact: true }).click();
  await page.locator('.settings-provider-choice', { hasText: 'DeepSeek' }).click();
  await page.getByText('填写 API key', { exact: true }).click();
  let releaseStatus;
  let statusCaptured;
  const statusGate = new Promise(resolve => { releaseStatus = resolve; });
  const statusStarted = new Promise(resolve => { statusCaptured = resolve; });
  await page.route('**/api/status', async route => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.mode === 'live') {
      statusCaptured();
      await statusGate;
    }
    await route.fulfill({ response, json: body });
  });
  await page.locator('.api-key-form input').fill('synthetic-valid');
  await page.getByRole('button', { name: '连接并验证', exact: true }).click();
  await statusStarted;
  await page.locator('.settings-close').click();
  await page.locator('.settings-dialog').waitFor({ state: 'detached' });
  await page.evaluate(() => { location.hash = '#settings/models'; });
  await page.getByRole('button', { name: '添加服务', exact: true }).waitFor();
  const statusArrived = page.waitForResponse(response => response.url() === base + '/api/status');
  releaseStatus();
  await (await statusArrived).finished();
  await page.unrouteAll({ behavior: 'wait' });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check(await page.locator('.settings-dialog').count() === 1, 'old successful connection cannot close reopened settings');
  await page.locator('.settings-close').click();
  check((await page.locator('#chat-composer').inputValue()) === '合成设置重新打开保护', 'ABA return retains current draft');
  check((await apiJson('/__e2e/state')).answers === 1, 'ABA connection never sends another message');
  check(pageErrors.length === 0, 'no uncaught page errors');
  writeFileSync(join(out, 'onboarding-e2e.json'), JSON.stringify({
    passed: true, syntheticProvider: true, realAccount: false, automaticSends: 0,
    explicitSuccessfulSends: 1, cancelledVerificationNotSaved: true,
    draftsAndAttachmentsRetained: true, staleSingleAndGroupRefusalsStayInOrigin: true, settingsReopenProtected: true,
    viewports: [1280, 1920, 375], themes: ['light', 'dark'], pageErrors,
  }, null, 2));
} finally {
  await browser.close();
}
