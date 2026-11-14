import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// playwright-core is not a project dependency: point DAILYBOT_E2E_PLAYWRIGHT at an installed copy (see README.md).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');

// 群里成员等确认的本机命令卡出现在群对话里（修复前哪里都看不到）。参数：种子 JSON、输出目录；
// 宿主取 DAILYBOT_E2E_BASE，数据目录取 DAILYBOT_E2E_DATA_DIR（隔离临时目录，核对 instanceId 后才写入一行 pending_approval）。
const seed = JSON.parse(process.argv[2]);
const out = process.argv[3];
const base = process.env.DAILYBOT_E2E_BASE ?? 'http://127.0.0.1:4391';
const dataDir = process.env.DAILYBOT_E2E_DATA_DIR;
assert(out && dataDir, 'Set DAILYBOT_E2E_DATA_DIR and an output directory');
assert(/^https?:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base), 'An explicit isolated loopback host is required');
const realTmp = realpathSync(tmpdir());
const realData = realpathSync(dataDir);
assert(realData !== realTmp && realData.startsWith(`${realTmp}${sep}`), 'Only temporary data under OS tmpdir is allowed');
mkdirSync(out, { recursive: true });

const requestJson = async (path, body) => {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  assert(response.ok, `${path}: HTTP ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
};
const post = (path, body) => requestJson(path, body);
const get = path => requestJson(path);

const results = { base, dataDir: realData, simulation: true, widths: {}, failures: [] };
const failures = results.failures;
let browser;
let db;
const contexts = new Set();

function assertPendingCommand(card) {
  return card.locator('.command-card-status').filter({ hasText: '等待确认' }).waitFor({ timeout: 10_000 });
}

async function open(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  contexts.add(ctx);
  const page = await ctx.newPage();
  page.on('pageerror', error => failures.push(`${width}: ${error.message}`));
  await page.addInitScript(() => localStorage.setItem('dailybot.onboarding.completed', 'true'));
  await page.goto(base);
  await page.locator('.chat-header').waitFor();
  const groupItem = page.locator('.group-item[aria-label^="打开群聊 命令验收组"]');
  await groupItem.waitFor({ state: 'attached' });
  const menu = page.locator('.mobile-menu');
  if (await menu.isVisible() && !await page.locator('.sidebar.open').count()) {
    await menu.click();
    await page.locator('.sidebar.open').waitFor();
  }
  await groupItem.click();
  await page.locator('.sidebar.open').waitFor({ state: 'detached' });
  await page.locator('.group-conversation').waitFor();
  await page.locator('#chat-composer').waitFor();
  await page.locator('.group-conversation .messages').filter({ hasText: '看一下磁盘还剩多少' }).waitFor();
  return { ctx, page };
}

try {
  const expectedInstance = createHash('sha256').update(realData).digest('hex').slice(0, 16);
  const [status, health] = await Promise.all([get('/api/status'), get('/api/health')]);
  assert.equal(status.mode, 'simulation', 'This regression requires a Faux host');
  assert.equal(status.environment, basename(realData), 'Host data directory must match DAILYBOT_E2E_DATA_DIR');
  assert.equal(health.instance, expectedInstance, 'Host instance must match realpath of DAILYBOT_E2E_DATA_DIR');

  const group = await post('/api/groups', {
    requestId: `e2e-gcmd-${Date.now()}`,
    name: '命令验收组',
    memberBotIds: [seed.meeting],
  });
  const sent = await post(`/api/groups/${group.groupId}/messages`, {
    content: '看一下磁盘还剩多少',
    requestId: `e2e-gcmd-m-${Date.now()}`,
    mentions: [seed.meeting],
  });
  let settled;
  for (let i = 0; i < 60; i += 1) {
    const task = await get(`/api/tasks/${sent.taskId}`);
    if (!['queued', 'running'].includes(task.status)) {
      settled = task;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert(settled, 'Parent group task did not settle in time');
  assert.equal(settled.status, 'succeeded', 'Synthetic parent group task must succeed');

  const chatState = await get(`/api/groups/${group.groupId}/chat`);
  const member = chatState.delegatedTasks.find(
    child => child.parentTaskId === sent.taskId && child.botId === seed.meeting,
  );
  assert(member, 'Expected delegated child task owned by parent task and mentioned member');
  assert.equal(member.groupId, group.groupId, 'Delegated child task must belong to target group');
  const host = (await get('/api/bots')).bots.find(bot => bot.isMain);
  assert(host, 'Main assistant host is required');

  // Written the way the host writes it: the run row, then its command.updated event under the host's id.
  // Kept strictly in pending_approval and never clicked/approved so no command executes.
  function requestApproval() {
    const now = new Date().toISOString();
    db = new DatabaseSync(join(realData, 'product.sqlite'));
    try {
      db.prepare(`INSERT INTO command_runs(id, task_id, run_id, bot_id, origin, command, cwd, reason, flagged, status, decided_by,
        expires_at, output, output_truncated, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run('e2e-gcmd', member.taskId, member.taskId, seed.meeting, 'delegation', 'df -h', '/', '看磁盘剩余空间', null,
          'pending_approval', null, null, '', 0, now, now);
      db.prepare('INSERT INTO events(key, type, bot_id, task_id, data, created_at) VALUES(?,?,?,?,?,?)')
        .run(null, 'command.updated', host.botId, member.taskId, JSON.stringify({ id: 'e2e-gcmd', status: 'pending_approval' }), now);
    } finally {
      db.close();
      db = undefined;
    }
  }

  browser = await chromium.launch({ executablePath: process.env.DAILYBOT_E2E_CHROME });
  // Live: the group is already open when the member asks; the card must appear via SSE without reopening anything.
  const live = await open(1280, 800);
  requestApproval();
  const card = live.page.locator('.command-card.status-pending_approval', { hasText: 'df -h' });
  results.live = await card.waitFor({ timeout: 10_000 }).then(() => assertPendingCommand(card)).then(() => true, () => false);
  if (!results.live) failures.push('1280: 群已打开时，成员请求确认的命令卡没有出现');
  await live.page.screenshot({ path: `${out}/group-command-1280.png` });
  await live.ctx.close();
  contexts.delete(live.ctx);

  for (const [width, height] of [[1920, 1080], [375, 812]]) {
    const { ctx, page } = await open(width, height);
    const shown = page.locator('.command-card.status-pending_approval', { hasText: 'df -h' });
    const ok = await shown.waitFor({ timeout: 10_000 }).then(() => assertPendingCommand(shown)).then(() => true, () => false);
    if (ok) await shown.scrollIntoViewIfNeeded();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    results.widths[width] = { shown: ok, overflow };
    if (!ok) failures.push(`${width}: 看不到命令卡`);
    if (overflow) failures.push(`${width}: 横向滚动`);
    await page.screenshot({ path: `${out}/group-command-${width}.png` });
    await ctx.close();
    contexts.delete(ctx);
  }

  const afterChat = await get(`/api/groups/${group.groupId}/chat`);
  const commandRecord = afterChat.commands.find(entry => entry.id === 'e2e-gcmd');
  assert.equal(commandRecord?.status, 'pending_approval', 'Synthetic command must remain pending_approval without execution');
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  try { db?.close(); } catch (error) { failures.push(`db cleanup: ${error instanceof Error ? error.message : String(error)}`); }
  for (const ctx of contexts) {
    try { await ctx.close(); }
    catch (error) { failures.push(`context cleanup: ${error instanceof Error ? error.message : String(error)}`); }
  }
  try { await browser?.close(); }
  catch (error) { failures.push(`browser cleanup: ${error instanceof Error ? error.message : String(error)}`); }
  writeFileSync(`${out}/group-command-e2e.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  process.exitCode = failures.length ? 1 : 0;
}
