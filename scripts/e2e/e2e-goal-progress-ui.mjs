// Real GoalsPanel, synthetic read responses: race/error/event tests without a model or persisted work.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const report = { synthetic: true, checks: [], errors: [] };
const harness = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { GoalsPanel } from '/src/GoalsPanel.tsx';
import { SidePanel } from '/src/SidePanel.tsx';
import '/src/styles.css';
import '/src/details.css';
const stamp = '2026-11-12T01:00:00Z';
const goals = ['a', 'b'].map(id => ({ goalId: id, botId: id, title: '合成目标 ' + id,
  status: 'active', revision: 3, doneWhen: '你说停', deliverable: '每周一页纸', nextStep: '第一期',
  createdAt: stamp, updatedAt: stamp, sourceTaskId: 'source-' + id }));
const bots = goals.map(goal => ({ botId: goal.botId, name: '助手 ' + goal.botId }));
class SyntheticEvents {
  static OPEN = 1;
  readyState = 1;
  handlers = new Map();
  constructor() { window.events = this; }
  addEventListener(name, callback) { this.handlers.set(name, callback); }
  close() {}
}
window.EventSource = SyntheticEvents;
window.emitGoalEvent = (type = 'task.updated', botId = 'a') => window.events?.handlers.get('events')?.({
  data: JSON.stringify([{ seq: Date.now(), type, botId, data: {}, createdAt: stamp }]),
});
window.resetGoalEvents = () => window.events?.handlers.get('reset')?.({ data: JSON.stringify({ latest: Date.now() }) });
window.disconnectGoalEvents = () => window.events?.onerror?.();
const get = async path => {
  const response = await fetch(path);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error);
  return value;
};
const loadPlans = botId => get('/__plans/' + botId);
const loadProgress = goalId => get('/__progress/' + goalId);
function Harness() {
  const [currentGoals, setGoals] = React.useState(goals);
  window.reviseGoal = goalId => setGoals(previous => previous.map(goal => goal.goalId === goalId
    ? { ...goal, revision: goal.revision + 1 } : goal));
  return <SidePanel section="goals" onClose={() => {}}>
    <GoalsPanel goals={currentGoals} bots={bots} busy={false}
      onAct={async () => { if (window.failGoalAct) throw new Error('合成目标操作失败'); }}
      onLink={async () => { if (window.failGoalLink) throw new Error('合成计划关联失败'); }}
      onOpenChat={() => {}} loadPlans={loadPlans} loadProgress={loadProgress}
      onOpenRun={(botId, taskId) => { document.getElementById('opened').textContent = botId + ':' + taskId; }} />
  </SidePanel>;
}
createRoot(document.getElementById('root')).render(<Harness />);
`;
const root = resolve('web');
const server = await createServer({
  configFile: false, root, server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'goal-progress-ui',
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url !== '/__goal-ui') return next();
        res.setHeader('content-type', 'text/html');
        res.end('<meta name="viewport" content="width=device-width,initial-scale=1">'
          + '<div id="root"></div><output id="opened"></output>'
          + '<script type="module" src="/__goal_ui.tsx"></script>');
      });
    },
    resolveId(id) { if (id === '/__goal_ui.tsx') return resolve(root, '__goal_ui.tsx'); },
    load(id) { if (id === resolve(root, '__goal_ui.tsx')) return harness; },
  }],
});
const run = (taskId, status = 'running') => ({ taskId, status, goalRevision: 2,
  kind: 'manual', live: false, createdAt: '2026-11-12T01:00:00Z', routine: { id: 'plan', name: '合成周报计划' } });
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', error => report.errors.push(error.message));
  let runs = [run('first')];
  let fail = false;
  let failPlans = false;
  let reads = 0;
  await page.route('**/__progress/*', route => {
    reads++;
    const goalId = route.request().url().split('/').at(-1);
    return route.fulfill({ status: fail ? 503 : 200, contentType: 'application/json',
      body: JSON.stringify(fail ? { error: '合成运行读取失败' } : { goalId, runs: goalId === 'a' ? runs : [] }) });
  });
  await page.route('**/__plans/*', route => route.fulfill({ status: failPlans ? 503 : 200, contentType: 'application/json',
    body: JSON.stringify(failPlans ? { error: '合成计划读取失败' } : [{ id: 'plan-' + route.request().url().split('/').at(-1),
      name: '当前计划 ' + route.request().url().split('/').at(-1), paused: false }]) }));
  await page.goto(`http://127.0.0.1:${address.port}/__goal-ui`);
  await page.getByRole('button', { name: /合成目标 a/u }).click();
  const recent = page.locator('.goal-runs');
  await recent.getByText('最近运行', { exact: true }).waitFor({ timeout: 5000 });
  await recent.getByText(/模拟运行/u).waitFor();
  assert.match(await recent.innerText(), /运行中/u);
  assert.match(await recent.innerText(), /目标第 2 版/u);
  await recent.getByRole('button', { name: '查看记录', exact: true }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#opened').textContent(), 'a:first');
  report.checks.push('actual run status, frozen revision, simulation and keyboard opening');

  runs = [{ ...run('finished', 'succeeded'), deliverable: { id: 'page', rootId: 'page', title: '已保存成果', version: 2 } }];
  await page.evaluate(() => window.emitGoalEvent());
  await recent.getByText(/已保存成果/u).waitFor();
  assert.match(await recent.innerText(), /已完成/u);
  report.checks.push('task events refresh the current goal and expose explicit deliverables');
  fail = true;
  await page.evaluate(() => window.resetGoalEvents());
  await recent.getByRole('alert').waitFor();
  assert.equal(await recent.locator('.goal-run').count(), 0, 'failed reads remove stale facts');
  fail = false;
  const beforeReconnect = reads;
  await page.evaluate(() => window.disconnectGoalEvents());
  await recent.getByText(/已保存成果/u).waitFor();
  assert(reads > beforeReconnect, 'disconnected safety polling resumes reads');
  report.checks.push('reset errors withdraw stale facts and disconnected polling recovers');

  let release, captured;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { captured = resolve; });
  let held = false;
  await page.route('**/__progress/a', async route => {
    if (held) return route.fallback();
    held = true;
    captured();
    await gate;
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ goalId: 'a', runs: [run('late')] }) });
  });
  await page.evaluate(() => window.emitGoalEvent());
  await ready;
  await page.getByRole('button', { name: '返回目标', exact: true }).click();
  await page.getByRole('button', { name: /合成目标 b/u }).click();
  await recent.getByText('尚无记录归属的运行；旧记录不推断。', { exact: true }).waitFor();
  const arrived = page.waitForResponse(response => response.url().endsWith('/__progress/a'));
  release();
  await arrived;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await recent.locator('.goal-run').count(), 0, 'an earlier goal response cannot replace the current empty state');
  report.checks.push('goal changes reject delayed earlier responses without inventing historical work');

  let releasePlans, capturedPlans;
  const planGate = new Promise(resolve => { releasePlans = resolve; });
  const planReady = new Promise(resolve => { capturedPlans = resolve; });
  let planHeld = false;
  await page.route('**/__plans/a', async route => {
    if (planHeld) return route.fallback();
    planHeld = true;
    capturedPlans();
    await planGate;
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify([{ id: 'late-plan', name: '过期计划', paused: false }]) });
  });
  await page.getByRole('button', { name: '返回目标', exact: true }).click();
  await page.getByRole('button', { name: /合成目标 a/u }).click();
  await planReady;
  await page.getByRole('button', { name: '返回目标', exact: true }).click();
  await page.getByRole('button', { name: /合成目标 b/u }).click();
  await page.getByRole('switch', { name: '「当前计划 b」属于这个目标', exact: true }).waitFor();
  const plansArrived = page.waitForResponse(response => response.url().endsWith('/__plans/a'));
  releasePlans();
  await plansArrived;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.getByRole('switch', { name: '「过期计划」属于这个目标', exact: true }).count(), 0);
  report.checks.push('plan reads from an earlier goal visit cannot replace the current goal plans');

  let releaseError, capturedError;
  const errorGate = new Promise(resolve => { releaseError = resolve; });
  const errorReady = new Promise(resolve => { capturedError = resolve; });
  let errorHeld = false;
  await page.route('**/__progress/a', async route => {
    if (errorHeld) return route.fallback();
    errorHeld = true;
    capturedError();
    await errorGate;
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '过期读取错误' }) });
  });
  await page.getByRole('button', { name: '返回目标', exact: true }).click();
  await page.getByRole('button', { name: /合成目标 a/u }).click();
  await errorReady;
  runs = [{ ...run('newer'), live: true }];
  await page.evaluate(() => window.resetGoalEvents());
  await recent.locator('[data-task-id="newer"]').waitFor();
  const errorArrived = page.waitForResponse(response => response.url().endsWith('/__progress/a'));
  releaseError();
  await errorArrived;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await recent.locator('[data-task-id="newer"]').count(), 1);
  assert.equal(await recent.getByRole('alert').count(), 0, 'an older failure cannot withdraw a newer successful snapshot');
  assert.equal((await recent.innerText()).includes('模拟运行'), false, 'the live flag is represented honestly in this synthetic fixture');
  report.checks.push('a late same-visit failure cannot clear newer facts; the supplied live flag controls the simulation label');

  const currentPlan = page.getByRole('switch', { name: '「当前计划 a」属于这个目标', exact: true });
  const planReadError = page.locator('.goal-page [role="alert"]', { hasText: '合成计划读取失败' });
  failPlans = true;
  await page.evaluate(() => window.reviseGoal('a'));
  await planReadError.waitFor();
  failPlans = false;
  await page.evaluate(() => window.reviseGoal('a'));
  await currentPlan.waitFor();
  assert.equal(await planReadError.count(), 0, 'a successful same-goal revision read clears its earlier plan-read error');
  for (const action of ['act', 'link']) {
    await page.evaluate(action => {
      window.failGoalAct = action === 'act';
      window.failGoalLink = action === 'link';
    }, action);
    if (action === 'act') await page.getByRole('button', { name: '暂停', exact: true }).click();
    else await currentPlan.click();
    const message = action === 'act' ? '合成目标操作失败' : '合成计划关联失败';
    const actionError = page.locator('.goal-page [role="alert"]', { hasText: message });
    await actionError.waitFor();
    failPlans = true;
    await page.evaluate(() => window.reviseGoal('a'));
    await planReadError.waitFor();
    failPlans = false;
    await page.evaluate(() => window.reviseGoal('a'));
    await currentPlan.waitFor();
    assert.equal(await planReadError.count(), 0);
    assert.equal(await actionError.count(), 1, 'plan read recovery cannot dismiss an unrelated operation failure');
  }
  report.checks.push('same-goal plan-read recovery clears only plan errors and preserves action/link errors');
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  await server.close();
  await writeFile(resolve(out, 'goal-progress-ui.json'), JSON.stringify(report, null, 2));
}
