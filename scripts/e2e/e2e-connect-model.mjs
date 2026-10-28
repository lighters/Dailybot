// E2E verification for F1 "连接一个模型" onboarding dialog (direction A, spec §8).
// NOTE: This is a Playwright page.route mock pending Kaze's DAILYBOT_KEY_VERIFY_STUB host:
// - POST /api/models/connections/*/api-key is intercepted via page.route: in 'hold' mode the request
//   is held pending to capture the testing state; in 'auth' / 'hold' mode it returns HTTP 400
//   { error: 'upstream said: invalid api key sk-SECRET', kind: 'auth', status: 401 } without saving;
//   in 'ok' mode it forwards { key } to the real host so /api/status and /api/models genuinely switch
//   to live mode.
// - POST /api/tasks/*/retry-reply is recorded to assert onRetry(taskId) is called exactly once; if the
//   unpatched host returns 409 for a simulated task, the route fulfills with 202 and pairs it with a
//   synthetic live reply in GET /api/bots/*/chat.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const outArg = process.argv[3] ?? process.argv[2];
const base = process.env.DAILYBOT_E2E_BASE;
const playwrightPkg = process.env.DAILYBOT_E2E_PLAYWRIGHT;
const executablePath = process.env.DAILYBOT_E2E_CHROME;
if (!outArg || !base || !playwrightPkg || !executablePath) {
  console.error(
    '用法：DAILYBOT_E2E_BASE=... DAILYBOT_E2E_PLAYWRIGHT=... DAILYBOT_E2E_CHROME=... node scripts/e2e/e2e-connect-model.mjs <out-dir>',
  );
  process.exit(2);
}
mkdirSync(outArg, { recursive: true });
const require = createRequire(import.meta.url);
const { chromium } = require(playwrightPkg);

function check(condition, label, detail = '') {
  if (!condition) {
    console.error(`FAIL: ${label}${detail ? ` — ${detail}` : ''}`);
    process.exit(1);
  }
  console.log(`PASS: ${label}`);
}

async function assertLayoutAndShot(page, fileName, { afterSuccess = false } = {}) {
  await page.waitForFunction(() => {
    const sidebar = document.querySelector('.sidebar');
    if (sidebar && window.innerWidth <= 800 && !sidebar.classList.contains('open')) {
      return sidebar.getBoundingClientRect().right <= 0;
    }
    return true;
  });
  const metrics = await page.evaluate(() => {
    const scroller = document.scrollingElement ?? document.documentElement;
    const sidebar = document.querySelector('.sidebar');
    return {
      scrollWidth: scroller.scrollWidth,
      innerWidth: window.innerWidth,
      scrollX: window.scrollX,
      sidebarRight: sidebar ? sidebar.getBoundingClientRect().right : 0,
      dialogCount: document.querySelectorAll('.connect-model-dialog').length,
    };
  });
  check(
    metrics.scrollWidth <= metrics.innerWidth && metrics.scrollX === 0,
    `${fileName}: no horizontal scroll (scrollWidth <= innerWidth and scrollX === 0)`,
    JSON.stringify(metrics),
  );
  if (metrics.innerWidth <= 800) {
    check(
      metrics.sidebarRight <= 0,
      `${fileName}: mobile rail drawer is off-screen`,
      JSON.stringify(metrics),
    );
  }
  if (afterSuccess) {
    const locatorCount = await page.locator('.connect-model-dialog').count();
    check(
      metrics.dialogCount === 0 && locatorCount === 0,
      `${fileName}: dialog element is gone after success`,
      JSON.stringify({ ...metrics, locatorCount }),
    );
  }
  await page.screenshot({ path: join(outArg, fileName) });
}

const browser = await chromium.launch({ executablePath, headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  let verifyMode = 'auth';
  let releaseHold = null;
  let holdReached = null;
  let lastVerifyRequestBody = null;
  const retryRequests = [];
  let syntheticLiveReplyForTask = null;

  await page.route('**/api/models/connections/*/api-key', async route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.continue();
    const raw = req.postDataJSON();
    lastVerifyRequestBody = raw;
    if (verifyMode === 'hold') {
      if (holdReached) holdReached();
      await new Promise(resolve => {
        releaseHold = resolve;
      });
    }
    if (verifyMode === 'auth' || verifyMode === 'hold') {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'upstream said: invalid api key sk-SECRET',
          kind: 'auth',
          status: 401,
        }),
      });
      return;
    }
    // 'ok' mode: forward { key } without verify:true to the real host so it genuinely leaves simulation.
    const res = await fetch(req.url(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: raw?.key ?? 'sk-live-verified-key' }),
    });
    const text = await res.text();
    await route.fulfill({
      status: res.status,
      contentType: 'application/json',
      body: text,
    });
  });

  await page.route('**/api/tasks/*/retry-reply', async route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.continue();
    const match = /\/api\/tasks\/([^/]+)\/retry-reply/u.exec(req.url());
    const taskId = match?.[1] ?? 'unknown';
    retryRequests.push({ taskId, body: req.postDataJSON() });
    const real = await fetch(req.url(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: req.postData() ?? '{}',
    });
    if (real.ok) {
      const body = await real.text();
      await route.fulfill({ status: real.status, contentType: 'application/json', body });
      return;
    }
    syntheticLiveReplyForTask = taskId;
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ taskId: `${taskId}-retry`, status: 'succeeded' }),
    });
  });

  await page.route('**/api/bots/*/chat*', async route => {
    const res = await route.fetch();
    const data = await res.json();
    if (syntheticLiveReplyForTask && Array.isArray(data.messages)) {
      const origTask = (data.tasks ?? []).find(t => t.taskId === syntheticLiveReplyForTask);
      if (origTask) {
        origTask.replyRetryTaskId = `${syntheticLiveReplyForTask}-retry`;
      }
      const retryTaskId = `${syntheticLiveReplyForTask}-retry`;
      const exists = data.messages.some(m => m.taskId === retryTaskId);
      if (!exists) {
        const now = new Date().toISOString();
        data.tasks = [
          ...(data.tasks ?? []),
          {
            taskId: retryTaskId,
            runId: retryTaskId,
            botId: data.bot?.botId ?? 'main',
            prompt: origTask?.prompt ?? '帮我整理今天的三件重点工作',
            status: 'succeeded',
            phase: '已完成',
            revision: 1,
            history: [],
            maxRequests: 12,
            delayMs: 0,
            replyRetryOf: syntheticLiveReplyForTask,
            modelRoute: {
              tier: 'fast',
              candidates: [{ providerId: 'deepseek', modelId: 'deepseek-chat' }],
            },
            modelUsage: {
              tier: 'fast',
              providerId: 'deepseek',
              modelId: 'deepseek-chat',
              attempts: 1,
              fallbacks: [],
            },
            botSnapshot: data.bot,
            createdAt: now,
            updatedAt: now,
          },
        ];
        data.messages = [
          ...data.messages,
          {
            id: `msg-${retryTaskId}`,
            botId: data.bot?.botId ?? 'main',
            taskId: retryTaskId,
            role: 'assistant',
            content: '已为你整理今天的三件重点工作：\n1. 确认周会纪要\n2. 跟进接口联调\n3. 发布本周进展',
            createdAt: now,
          },
        ];
      }
    }
    await route.fulfill({
      status: res.status(),
      contentType: 'application/json',
      body: JSON.stringify(data),
    });
  });

  // Scenario 1: Fresh host -> click welcome card「连接模型」-> title「连接一个模型」and 2 cards visible
  // without scrolling at 1280×800 and 375×667.
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForSelector('.connect-card');
  const stripButtonsOnWelcome = await page.locator('.simulation-strip button').count();
  check(stripButtonsOnWelcome === 0, 'scenario 1: SimulationStrip hides button while welcome card is visible');

  await page.click('.connect-card button.primary');
  await page.waitForSelector('.connect-model-dialog');
  const titleText = await page.textContent('#connect-model-title');
  check(titleText?.trim() === '连接一个模型', 'scenario 1: dialog title is 连接一个模型');

  for (const [width, height] of [
    [1280, 800],
    [375, 667],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(120);
    const cards = page.locator('.connect-provider-card');
    const cardCount = await cards.count();
    check(cardCount === 2, `scenario 1 (${width}x${height}): 2 recommended provider cards rendered`);
    const cardNames = await cards.locator('.connect-provider-title strong').allTextContents();
    check(
      cardNames.length === 2 && cardNames[0] === 'DeepSeek' && cardNames[1] === 'Kimi',
      `scenario 1 (${width}x${height}): recommended cards are DeepSeek and Kimi in order`,
      cardNames.join(', '),
    );
    const titleBox = await page.locator('#connect-model-title').boundingBox();
    check(
      Boolean(titleBox && titleBox.y >= 0 && titleBox.y + titleBox.height <= height),
      `scenario 1 (${width}x${height}): title visible without scrolling`,
    );
    for (let i = 0; i < cardCount; i += 1) {
      const box = await cards.nth(i).boundingBox();
      check(
        Boolean(box && box.y >= 0 && box.y + box.height <= height),
        `scenario 1 (${width}x${height}): card ${i + 1} visible without scrolling`,
        JSON.stringify(box),
      );
    }
    await assertLayoutAndShot(page, `connect-empty-${width}.png`);
  }

  // Scenario 2: Testing state + HTTP 400 { error, kind: 'auth', status: 401 } failure ->
  // auth copy with（401）shown, raw error never in page text, verify === true sent, GET /api/status still simulation.
  await page.setViewportSize({ width: 1280, height: 800 });
  verifyMode = 'hold';
  const holdPromise = new Promise(resolve => {
    holdReached = resolve;
  });
  const keyInput = page.locator('.connect-provider-card.selected input[type="password"]');
  await keyInput.fill('sk-3f9a12345678c21e');
  const previewText = await page.textContent('.connect-key-preview');
  check(
    Boolean(previewText?.includes('sk-3••••c21e') && !previewText.includes('12345678')),
    'scenario 2: masked preview shows first 4 and last 4 chars without exposing full key',
  );

  await page.click('.connect-submit-btn');
  await holdPromise;
  check(
    lastVerifyRequestBody?.verify === true,
    'scenario 2: intercepted POST request body has verify === true',
    JSON.stringify(lastVerifyRequestBody),
  );
  await page.waitForSelector('text=发一条很小的测试请求，不计入今日预算');
  await assertLayoutAndShot(page, 'connect-testing-1280.png');
  await page.setViewportSize({ width: 375, height: 667 });
  await page.waitForTimeout(100);
  await assertLayoutAndShot(page, 'connect-testing-375.png');
  await page.setViewportSize({ width: 1280, height: 800 });

  if (releaseHold) releaseHold();
  const alertBox = page.locator('.connect-error-box[role="alert"]');
  await alertBox.waitFor({ state: 'visible' });
  const alertText = (await alertBox.textContent())?.trim() ?? '';
  check(
    alertText ===
      'DeepSeek 拒绝了这个 Key（401）。检查是否复制完整，或到 platform.deepseek.com → API Keys 重新生成。Key 没有保存。',
    'scenario 2: auth error copy with（401）is shown',
    alertText,
  );
  const fullPageText = (await page.textContent('body')) ?? '';
  check(
    !fullPageText.includes('upstream said') && !fullPageText.includes('sk-SECRET'),
    'scenario 2: neither upstream said nor sk-SECRET appears anywhere in the page text',
  );
  const statusAfter401 = await (await fetch(`${base}/api/status`)).json();
  check(
    statusAfter401.mode === 'simulation',
    'scenario 2: real host GET /api/status is still simulation after auth failure',
  );
  await assertLayoutAndShot(page, 'connect-error-1280.png');
  await page.setViewportSize({ width: 375, height: 667 });
  await page.waitForTimeout(100);
  await assertLayoutAndShot(page, 'connect-error-375.png');
  await page.setViewportSize({ width: 1280, height: 800 });

  // Close dialog, dismiss welcome card, send a simulated message to get a simulated reply.
  await page.click('.connect-model-close');
  await page.waitForSelector('.connect-model-dialog', { state: 'detached' });
  await page.click('.connect-card-link');
  await page.fill('#chat-composer', '帮我整理今天的三件重点工作');
  await page.click('button[aria-label="发送消息"]');
  await page.waitForSelector('.simulated-connect-button');

  // Scenario 3: Click「连接模型，真正处理这件事」-> 200 -> dialog closes, toast visible,
  // last simulated message gets a retry reply (onRetry called once), SimulationStrip gone.
  await page.click('.simulated-connect-button');
  await page.waitForSelector('.connect-model-dialog');
  const resendLead = await page.textContent('.connect-model-lead');
  check(
    Boolean(resendLead?.includes('连接后 Daily 会用真实模型重新回答你刚才的消息')),
    'scenario 3: dialog lead states the previous message will be re-answered',
  );

  verifyMode = 'ok';
  await page.locator('.connect-provider-card.selected input[type="password"]').fill('sk-live-9876543210abcd');
  await page.click('.connect-submit-btn');
  await page.waitForSelector('.connect-model-dialog', { state: 'detached' });

  const toast = page.locator('.connect-toast');
  await toast.waitFor({ state: 'visible' });
  const toastCopy = await toast.textContent();
  check(
    toastCopy?.trim() === '✓ 已连接 DeepSeek，正在用真实模型重新回答你刚才的消息',
    'scenario 3: top pill toast visible with resend copy',
    toastCopy ?? '',
  );

  await page.waitForSelector('.simulated-resent-note');
  check(
    retryRequests.length === 1,
    'scenario 3: onRetry called exactly once for the simulated task',
    `count=${retryRequests.length}`,
  );
  await page.waitForFunction(() => !document.querySelector('.simulation-strip'));
  const statusAfter200 = await (await fetch(`${base}/api/status`)).json();
  check(statusAfter200.mode === 'live', 'scenario 3: real host GET /api/status is now live');

  await assertLayoutAndShot(page, 'connect-success-1280.png', { afterSuccess: true });
  await page.setViewportSize({ width: 375, height: 667 });
  await page.waitForTimeout(100);
  await assertLayoutAndShot(page, 'connect-success-375.png', { afterSuccess: true });
  await page.setViewportSize({ width: 1280, height: 800 });

  // Scenario 4: Account menu ->「用量与预算」opens the original settings page.
  await page.click('.account-button');
  await page.waitForSelector('.account-menu');
  await page.click('.account-menu .account-model');
  await page.waitForSelector('.settings-dialog');
  const activeTab = await page.textContent('.settings-nav button[aria-current="page"]');
  check(
    activeTab?.trim() === '用量与预算',
    'scenario 4: account menu opens settings on 用量与预算 when connected',
    activeTab ?? '',
  );
  await page.waitForSelector('text=今日真实请求');
  const settingsBody = await page.textContent('.settings-pane');
  check(
    Boolean(settingsBody?.includes('今日真实请求') && settingsBody?.includes('模型服务')),
    'scenario 4: original 用量与预算 settings content is rendered',
  );
} finally {
  await browser.close();
}
