import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

// Isolated E2E for routine-result notifications using real NotificationService persistence and HTTP APIs.
// Never sends real OS notifications (no Electron client is attached; client/claim/ack run over loopback API).
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const outDir = resolve(process.argv[2] ?? '');
assert(process.argv[2], 'An output directory is required');
const base = process.env.DAILYBOT_E2E_BASE;
assert(base && /^https?:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base), 'Set DAILYBOT_E2E_BASE to an isolated loopback host');
mkdirSync(outDir, { recursive: true });

const report = {
  base,
  simulation: true,
  osNotificationsSent: false,
  startedAt: new Date().toISOString(),
  cases: [],
  failures: [],
};

async function api(path, options) {
  const response = await fetch(`${base}${path}`, options);
  const text = await response.text();
  assert(response.ok, `${options?.method ?? 'GET'} ${path} -> ${response.status}: ${text}`);
  return text ? JSON.parse(text) : undefined;
}

const json = (method, body) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function waitFor(predicate, description) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise(accept => setTimeout(accept, 100));
  }
  throw new Error(`Timed out: ${description}`);
}

let browser;
try {
  const status = await api('/api/status');
  assert.equal(status.mode, 'simulation', 'This regression requires a Faux host');
  const { bots } = await api('/api/bots');
  const main = bots.find(entry => entry.isMain);
  assert(main, 'Main assistant is required');
  const created = await api('/api/bots', json('POST', {
    name: '下班助手',
    purpose: '合成验收：汇总每日计划进展，保留待核项',
    requestId: `notif-bot-${randomUUID()}`,
  }));
  const bot = created.bot;
  const routine = await api(`/api/bots/${encodeURIComponent(bot.botId)}/routines`, json('POST', {
    name: '下班汇总',
    prompt: '合成验收：整理今日完成事项与待核项。',
    intervalMinutes: 60,
    requestId: `notif-routine-${randomUUID()}`,
  }));

  browser = await chromium.launch();
  const viewports = [
    ['desktop', { width: 1280, height: 820 }, true],
    ['wide', { width: 1920, height: 1080 }, true],
    ['phone', { width: 375, height: 812 }, false],
  ];

  for (const [viewportName, viewport, desktopShell] of viewports) {
    const entry = { viewport: viewportName, desktopShell, errors: [] };
    let context;
    try {
      const runTask = await api(
        `/api/bots/${encodeURIComponent(bot.botId)}/routines/${encodeURIComponent(routine.id)}/run`,
        json('POST', { requestId: `notif-run-${viewportName}-${randomUUID()}` }),
      );
      const settled = await waitFor(async () => {
        const task = await api(`/api/tasks/${encodeURIComponent(runTask.taskId)}`);
        return !['queued', 'running'].includes(task.status) ? task : undefined;
      }, `routine run ${runTask.taskId} settles`);
      assert.equal(settled.status, 'succeeded', 'Synthetic routine run must succeed');

      const recordId = `routine:${runTask.taskId}`;
      const clientState = await api('/api/notifications/client', json('PUT', { permission: 'granted' }));
      assert(clientState.pending >= 1, 'Pending routine notification should be claimable');
      const claimed = await api('/api/notifications/claim', json('POST', {}));
      const targetClaim = claimed.items.find(item => item.ids.includes(recordId));
      assert(targetClaim, `Expected claim to include ${recordId}`);
      for (const item of claimed.items) {
        await api('/api/notifications/ack', json('POST', { ids: item.ids, result: 'sent' }));
      }

      const beforeOpen = await api('/api/notifications');
      assert.equal(beforeOpen.client?.permission, 'granted');
      assert.equal(beforeOpen.client?.connected, true);
      assert.equal(beforeOpen.unseen[bot.botId], 1, 'Routine notification must be unseen before opening bot');
      const persistedRecord = beforeOpen.recent.find(item => item.id === recordId);
      assert(persistedRecord, 'Persisted routine notification must appear in /api/notifications');
      assert.equal(persistedRecord.status, 'sent');
      assert(!persistedRecord.seenAt, 'Notification seenAt must be unset before opening bot');

      context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
      await context.addInitScript(selectedBotId => {
        localStorage.setItem('dailybot.onboarding.completed', 'true');
        if (!localStorage.getItem('dailybot.selected')) localStorage.setItem('dailybot.selected', selectedBotId);
      }, main.botId);
      const page = await context.newPage();
      page.on('pageerror', error => entry.errors.push(String(error)));

      const query = desktopShell ? '?shell=desktop' : '';
      await page.goto(`${base}/${query}#settings/notifications`);
      await page.getByRole('heading', { name: '最近通知' }).waitFor();
      await page.getByText('已允许。计划到点后，结果会以系统通知弹出。').waitFor();
      const settingsText = await page.locator('.settings-pane').innerText();
      assert(settingsText.includes(`${bot.name} · ${routine.name}`), 'Recent notifications must list routine title');
      assert(settingsText.includes('系统通知已发出'), 'Recent notifications must reflect acked sent status');
      assert(settingsText.includes('未查看'), 'Recent notifications must show unread state');
      if (!desktopShell) {
        assert(settingsText.includes('手机和浏览器里只显示未读'), 'Browser/phone view shows non-desktop note');
      }

      if (viewportName === 'desktop') {
        const testReq = page.waitForResponse(
          res => res.url().endsWith('/api/notifications/test') && res.request().method() === 'POST',
        );
        await page.getByRole('button', { name: '发送测试通知', exact: true }).click();
        const testRes = await testReq;
        assert.equal(testRes.status(), 200);
        await page.locator('.settings-pane').getByText('Dailybot 测试通知').first().waitFor();
        const afterTest = await api('/api/notifications');
        assert(afterTest.recent.some(item => item.kind === 'test'), 'Test notification must persist in API');
      }

      entry.settingsOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.equal(entry.settingsOverflow, 0, 'Settings notifications must have no horizontal overflow');
      await page.screenshot({ path: join(outDir, `${viewportName}-settings.png`), animations: 'disabled' });
      await page.getByRole('button', { name: '关闭设置', exact: true }).click();

      if (await page.locator('.mobile-menu').isVisible()) {
        await page.locator('.mobile-menu').click();
        await page.locator('.sidebar.open').waitFor();
      }
      const row = page.locator(`.bot-item[data-bot-id="${bot.botId}"]`);
      await row.waitFor();
      const sidebarLabel = await row.getAttribute('aria-label');
      assert(sidebarLabel?.includes('1 条未查看的计划结果'), `Expected unread label, got: ${sidebarLabel}`);
      assert.equal(await row.locator('.bot-unread').count(), 1, 'Sidebar row must show unread indicator');
      assert.equal(await page.locator('.rail-results .rail-unread').count(), 1, 'Results rail entry must show unread dot');
      entry.sidebarOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.equal(entry.sidebarOverflow, 0, 'Sidebar view must have no horizontal overflow');
      await page.screenshot({ path: join(outDir, `${viewportName}-sidebar.png`), animations: 'disabled' });

      let listSynced = false;
      const trackBotsSync = async response => {
        if (listSynced) return;
        if (response.request().method() === 'GET' && response.url().endsWith('/api/bots') && response.status() === 200) {
          try {
            const payload = await response.json();
            if (!(bot.botId in (payload.unseen ?? {}))) listSynced = true;
          } catch {
            // Ignore non-JSON or closed-page reads during teardown.
          }
        }
      };
      page.on('response', trackBotsSync);
      try {
        const seenReq = page.waitForResponse(
          res => res.url().endsWith(`/api/bots/${encodeURIComponent(bot.botId)}/notifications/seen`)
            && res.request().method() === 'POST',
        );
        await row.click();
        assert.equal((await seenReq).status(), 200, 'Selecting bot must mark its notifications seen');
        await waitFor(async () => {
          const current = await api('/api/notifications');
          return !(bot.botId in current.unseen);
        }, 'unseen count clears in backend');
        await waitFor(() => listSynced, 'browser /api/bots list refreshes with cleared unseen');
      } finally {
        page.off('response', trackBotsSync);
      }
      await row.locator('.bot-unread').waitFor({ state: 'detached' });
      await page.locator('.rail-results .rail-unread').waitFor({ state: 'detached' });
      assert.equal(await row.locator('.bot-unread').count(), 0, 'Unread indicator must clear after opening bot');
      assert.equal(await page.locator('.rail-results .rail-unread').count(), 0, 'Results unread dot must clear after opening bot');

      await page.locator('.sidebar.open').waitFor({ state: 'detached' });
      await page.locator('.bot-heading').click();
      const plansGroup = page.locator('.side-panel .panel-group', {
        has: page.getByRole('heading', { name: '计划', exact: true }),
      });
      const planRow = plansGroup.locator('.panel-row-main', { hasText: routine.name }).first();
      await planRow.waitFor();
      await waitFor(async () => {
        const text = await planRow.innerText();
        return text.includes('上次结果：') && text.includes('系统通知已发出') && text.includes('已查看');
      }, 'plan card reflects delivered and seen state');
      entry.planCardText = await planRow.innerText();
      entry.panelOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.equal(entry.panelOverflow, 0, 'Bot details plan card must have no horizontal overflow');
      await page.screenshot({ path: join(outDir, `${viewportName}-plan-card.png`), animations: 'disabled' });

      const details = await api(`/api/bots/${encodeURIComponent(bot.botId)}/details`);
      assert.equal(details.deliveries?.[runTask.taskId]?.status, 'sent');
      assert(Boolean(details.deliveries?.[runTask.taskId]?.seenAt), 'Details deliveries must persist seenAt');

      await page.reload();
      await page.locator('.bot-heading').waitFor();
      const reloadedRow = page.locator(`.bot-item[data-bot-id="${bot.botId}"]`);
      await reloadedRow.waitFor({ state: 'attached' });
      assert.equal(await reloadedRow.locator('.bot-unread').count(), 0, 'Unread indicator must remain cleared after reload');
      assert.equal(await page.locator('.rail-results .rail-unread').count(), 0, 'Results unread dot must remain cleared after reload');
      const afterReload = await api('/api/notifications');
      assert(!(bot.botId in afterReload.unseen), 'Seen state must survive page reload');
      const reloadedRecord = afterReload.recent.find(item => item.id === recordId);
      assert(Boolean(reloadedRecord?.seenAt), 'Persisted notification seenAt must survive reload');
      assert.deepEqual(entry.errors, []);

      entry.taskId = runTask.taskId;
      entry.passed = true;
    } catch (error) {
      entry.passed = false;
      entry.error = String(error);
      report.failures.push({ viewport: viewportName, error: entry.error });
    } finally {
      await context?.close();
    }
    report.cases.push(entry);
    console.log(JSON.stringify(entry));
  }
} catch (error) {
  report.failures.push({ name: 'setup', error: String(error) });
  process.exitCode = 1;
} finally {
  await browser?.close();
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(outDir, 'notifications-e2e.json'), `${JSON.stringify(report, null, 2)}\n`);
  if (report.failures.length) process.exitCode = 1;
}
