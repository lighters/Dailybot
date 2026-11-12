// Real GoalsPanel and styles, synthetic read DTOs/events; no model, user data or persisted product writes.
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { createServer } from 'vite';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const repo = await realpath(resolve('.'));
const report = { synthetic: true, mockApi: true, checks: [], failures: [], errors: [] };
const harness = String.raw `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { GoalsPanel } from '/src/GoalsPanel.tsx';
import { SidePanel } from '/src/SidePanel.tsx';
import '/src/styles.css';
import '/src/details.css';
const stamp = '2026-11-13T01:00:00Z';
const goals = ['a', 'b'].map(id => ({ goalId: id, botId: id, title: '计划目标 ' + id, status: 'active', revision: 1,
  doneWhen: '你确认完成', deliverable: '一页纸', nextStep: '第一期', createdAt: stamp, updatedAt: stamp, sourceTaskId: 'source',
  routineIds: ['plan-' + id] }));
goals.push({ ...goals[0], goalId: 'owner', title: '另一个目标', routineIds: ['owned-plan'] });
class Events {
  static OPEN = 1;
  readyState = 1;
  handlers = new Map();
  constructor() {
    window.events = this;
  }
  addEventListener(type, callback) {
    this.handlers.set(type, callback);
  }
  close() {
  }
}
window.EventSource = Events;
window.planEvent = () => window.events.handlers.get('events')?.({ data: JSON.stringify([
    { seq: Date.now(), type: 'routine.updated', botId: 'a', data: { routineId: 'plan-a' }, createdAt: stamp }
  ]) });
window.goalEvent = (goalId, revision) => window.events.handlers.get('events')?.({ data: JSON.stringify([
    { seq: Date.now(), type: 'goal.updated', botId: 'a', data: { goalId, revision }, createdAt: stamp }
  ]) });
window.updateGoal = (id, patch) => window.changeGoal(id, patch);
window.planReset = () => window.events.handlers.get('reset')?.({ data: JSON.stringify({ latest: Date.now() }) });
window.planDisconnect = () => window.events.onerror?.();
const loadPlans = async (id) => {
  const r = await fetch('/__plans/' + id);
  const v = await r.json();
  if (!r.ok)
    throw new Error(v.error);
  return v;
};
function Harness() {
  const [currentGoals, setGoals] = React.useState(goals);
  const update = (id, patch) => setGoals(previous => previous.map(goal => goal.goalId === id
    ? { ...goal, ...patch, revision: goal.revision + 1 } : goal));
  window.changeGoal = update;
  return <SidePanel section="goals" onClose={() => {}}>
    <GoalsPanel
      goals={currentGoals}
      bots={goals.map(g => ({ botId: g.botId, name: '合成助手 ' + g.botId }))}
      busy={false}
      onAct={async (goal, action) => {
        if (!window.holdGoalChange)
          update(goal.goalId, { status: action === 'pause' ? 'paused' : 'active' });
      }}
      onOpenChat={() => {}}
      loadPlans={loadPlans}
      onLink={async (goal, id, linked) => {
        if (window.failLink)
          throw new Error('合成关联失败');
        update(goal.goalId, { routineIds: linked ? [...goal.routineIds, id] : goal.routineIds.filter(value => value !== id) });
      }}
      loadProgress={async (goalId) => ({ goalId, runs: [] })}
      onOpenRun={() => {}}
    />
  </SidePanel>;
}
createRoot(document.getElementById('root')).render(<React.StrictMode><Harness /></React.StrictMode>);
`;
const server = await createServer({
  configFile: false, root: join(repo, 'web'), cacheDir: join(out, 'vite-cache'),
  server: { host: '127.0.0.1', port: 0, fs: { allow: [repo, await realpath(join(repo, 'node_modules'))] } },
  plugins: [{ name: 'goal-plan-status-fixture',
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url !== '/__plans_ui')
            return next();
          res.setHeader('content-type', 'text/html');
          res.end('<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'
            + '<script type="module" src="/__plans_ui.tsx"></script>');
        });
      },
      resolveId(id) {
        if (id === '/__plans_ui.tsx')
          return join(repo, 'web/__plans_ui.tsx');
      },
      load(id) {
        if (id === join(repo, 'web/__plans_ui.tsx'))
          return harness;
      },
    }],
});
const future = '2099-01-01T01:00:00Z';
let browser;
try {
  await server.listen();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => report.errors.push(error.message));
  let name = '合成周报计划';
  let failed = false;
  let reads = 0;
  await page.route('**/__plans/*', route => {
    reads++;
    const id = route.request().url().split('/').at(-1);
    return route.fulfill({ status: failed ? 503 : 200, json: failed ? { error: '合成计划读取失败' }
        : [{ id: 'plan-' + id, name: id === 'a' ? name : '另一目标计划', paused: false, nextRunAt: future },
          ...(id === 'a' ? [{ id: 'owned-plan', name: '他目标计划', paused: false, nextRunAt: future }] : [])] });
  });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__plans_ui`);
  await page.getByRole('button', { name: /计划目标 a/u }).click();
  const row = page.locator('.goal-plan').first();
  await row.waitFor();
  const initial = await row.innerText();
  if (!initial.includes('下次计划时间'))
    report.failures.push('persisted nextRunAt must be visible in the real plan row');
  else {
    report.checks.push('persisted nextRunAt shown');
    const toggle = row.getByRole('switch');
    await toggle.focus();
    const identity = await toggle.evaluate(element => {
      window.planToggle = element;
      return element.getAttribute('aria-label');
    });
    name = '事件后的周报计划';
    await page.evaluate(() => window.planEvent());
    await row.getByText(name, { exact: true }).waitFor();
    if (!await page.evaluate(() => window.planToggle === document.activeElement && window.planToggle.isConnected)) {
      report.failures.push('successful refresh must keep the same focused switch');
    }
    report.checks.push(identity + ': event refresh retains DOM/focus');
    failed = true;
    await page.evaluate(() => window.planReset());
    await page.getByRole('alert').filter({ hasText: '计划暂时无法读取' }).waitFor();
    if ((await row.innerText()).includes('下次计划时间'))
      report.failures.push('failed read must withdraw old time');
    if (!await page.getByText('属于目标「另一个目标」', { exact: true }).count()) {
      report.failures.push('read failure must retain the independently known goal owner');
    }
    if (!await page.evaluate(() => window.planToggle === document.activeElement && window.planToggle.isConnected)) {
      report.failures.push('failed refresh must retain focused row identity');
    }
    failed = false;
    const before = reads;
    await page.evaluate(() => window.planDisconnect());
    await row.getByText(/下次计划时间/u).waitFor();
    if (reads <= before || await page.getByRole('alert').count())
      report.failures.push('read-domain recovery must clear only read error');
    report.checks.push('reset failure withdraws summary; disconnected poll recovers');
    let release;
    let ready;
    let used = false;
    const allowed = new Promise(accept => {
      release = accept;
    });
    const captured = new Promise(accept => {
      ready = accept;
    });
    await page.route('**/__plans/a', async (route) => {
      if (used)
        return route.fallback();
      used = true;
      ready();
      await allowed;
      await route.fulfill({ status: 503, json: { error: '过期访问的计划错误' } });
    });
    await page.evaluate(() => window.planEvent());
    await captured;
    await page.getByRole('button', { name: '返回目标', exact: true }).click();
    await page.getByRole('button', { name: /计划目标 b/u }).click();
    await page.getByText('另一目标计划', { exact: true }).waitFor();
    await page.getByRole('button', { name: '返回目标', exact: true }).click();
    await page.getByRole('button', { name: /计划目标 a/u }).click();
    await page.getByText(name, { exact: true }).waitFor();
    const arrived = page.waitForResponse(response => response.url().endsWith('/__plans/a'));
    release();
    await arrived;
    await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
    if (await page.getByRole('alert').count())
      report.failures.push('ABA must reject old visit errors');
    report.checks.push('ABA rejects old errors');
    for (const kind of ['success', 'error']) {
      let releaseOlder;
      let olderReady;
      let held = false;
      const allowedOlder = new Promise(accept => {
        releaseOlder = accept;
      });
      const readyOlder = new Promise(accept => {
        olderReady = accept;
      });
      await page.route('**/__plans/a', async (route) => {
        if (held)
          return route.fallback();
        held = true;
        olderReady();
        await allowedOlder;
        await route.fulfill(kind === 'error' ? { status: 503, json: { error: '旧读取失败' } }
          : { json: [{ id: 'plan-a', name: '旧快照计划', paused: false, nextRunAt: '2050-01-01T01:00:00Z' }] });
      });
      await page.evaluate(() => window.planEvent());
      await readyOlder;
      name = '较新快照计划-' + kind;
      await page.evaluate(() => window.planReset());
      await page.getByText(name, { exact: true }).waitFor();
      const oldArrived = page.waitForResponse(response => response.url().endsWith('/__plans/a'));
      releaseOlder();
      await oldArrived;
      await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
      if (await page.getByRole('alert').count() || await page.getByText('旧快照计划', { exact: true }).count()) {
        report.failures.push('same-visit older ' + kind + ' cannot override newer facts');
      }
      report.checks.push('same-visit older ' + kind + ' rejected');
    }
    await page.evaluate(() => {
      window.failLink = true;
    });
    await row.getByRole('switch').click();
    await page.getByRole('alert').filter({ hasText: '合成关联失败' }).waitFor();
    await page.evaluate(() => window.planReset());
    await row.getByText(/下次计划时间/u).waitFor();
    if (!await page.getByRole('alert').filter({ hasText: '合成关联失败' }).count()) {
      report.failures.push('read success must not clear association failure');
    }
    report.checks.push('plan read recovery keeps independent action errors');
    await page.evaluate(() => {
      window.failLink = false;
    });
    for (const action of ['pause', 'resume', 'unlink', 'link']) {
      let releaseRevision;
      const allowedRevision = new Promise(accept => {
        releaseRevision = accept;
      });
      let blocked = true;
      await page.route('**/__plans/a', async (route) => {
        if (blocked)
          await allowedRevision;
        return route.fallback();
      });
      await row.getByRole('switch').evaluate(element => {
        window.revisionToggle = element;
      });
      if (action === 'pause' || action === 'resume') {
        await page.getByRole('button', { name: action === 'pause' ? '暂停' : '继续', exact: true }).click();
      }
      else
        await row.getByRole('switch').click();
      await page.getByText('正在更新计划状态…', { exact: true }).waitFor();
      const pending = await row.innerText();
      if (/下次计划时间|原定时间|计划已单独恢复|随目标暂停/u.test(pending)) {
        report.failures.push(action + ': old metadata must not combine with new goal revision');
      }
      if (!await page.evaluate(() => window.revisionToggle.isConnected
        && window.revisionToggle === document.querySelector('.goal-plan [role=switch]'))) {
        report.failures.push(action + ': revision refresh cannot replace the switch');
      }
      if ((action === 'link' || action === 'unlink') && !await page.evaluate(() => window.revisionToggle === document.activeElement)) {
        report.failures.push(action + ': association switch focus must remain');
      }
      blocked = false;
      releaseRevision();
      await row.getByText(/下次计划时间/u).waitFor();
      report.checks.push(action + ': summary waits for its matching goal revision and keeps row identity');
    }
    await page.evaluate(() => window.updateGoal('a', { status: 'paused' }));
    await row.getByText(/此计划未暂停|计划已单独恢复/u).waitFor();
    await row.getByRole('switch').focus();
    await row.getByRole('switch').evaluate(element => {
      window.watermarkToggle = element;
    });
    await page.evaluate(() => {
      window.goalEvent('a', 7);
      window.planEvent();
    });
    await page.getByText('正在更新计划状态…', { exact: true }).waitFor();
    if (/下次计划时间|原定时间|计划已单独恢复|此计划未暂停/u.test(await row.innerText())) {
      report.failures.push('observed goal revision must hide plan metadata until goal props catch up');
    }
    if (!await page.evaluate(() => window.watermarkToggle === document.activeElement && window.watermarkToggle.isConnected)) {
      report.failures.push('goal watermark wait cannot replace the focused switch');
    }
    await page.evaluate(() => window.updateGoal('a', { status: 'active' }));
    await row.getByText(/下次计划时间/u).waitFor();
    report.checks.push('real goal.updated revision watermark waits for goal props and preserves row/focus');
    await page.evaluate(() => {
      window.holdGoalChange = true;
    });
    await page.getByRole('button', { name: '暂停', exact: true }).click();
    await page.getByText('正在更新计划状态…', { exact: true }).waitFor();
    const ackRead = page.waitForResponse(response => response.url().endsWith('/__plans/a'));
    await page.evaluate(() => window.planReset());
    await ackRead;
    await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
    if (/下次计划时间|此计划未暂停/u.test(await row.innerText())) {
      report.failures.push('known write success must wait for its next goal revision without relying on events');
    }
    await page.evaluate(() => {
      window.updateGoal('a', { status: 'paused' });
      window.holdGoalChange = false;
    });
    await row.getByText(/此计划未暂停/u).waitFor();
    report.checks.push('known action acknowledgement waits for the committed next revision without an event');
    for (const width of [1280, 1920, 375]) {
      await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
      await page.screenshot({ path: join(out, `goal-plan-status-${width}.png`) });
    }
  }
}
finally {
  if (browser)
    await browser.close();
  await server.close();
  await writeFile(join(out, 'goal-plan-status-ui.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
