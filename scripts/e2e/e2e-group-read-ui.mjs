import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const dir = await mkdtemp(join(tmpdir(), 'dailybot-group-read-ui-'));
const root = await realpath(resolve('web'));
const CAPTURE_TIMEOUT_MS = 15_000;
async function capturedRead(ready) {
  let timer;
  try {
    await Promise.race([ready, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Fixture read was not captured')), CAPTURE_TIMEOUT_MS);
    })]);
  } finally { clearTimeout(timer); }
}
const stamp = '2026-11-13T00:00:00.000Z';
const host = {
  botId: 'host', name: '合成主持', purpose: '离线组件取证', ownerId: 'owner', status: 'active', profileVersion: 1,
  isMain: true, pinned: false, hidden: false, createdAt: stamp, updatedAt: stamp,
};
const member = { ...host, botId: 'writer', name: '合成作者', isMain: false };
const listing = { group: {
  groupId: 'read-group', hostBotId: host.botId, memberBotIds: [member.botId], name: '组件群', status: 'active',
  revision: 1, createdAt: stamp, updatedAt: stamp,
}, host, members: [member] };
const page = {
  id: 'dlv:source', taskId: 'source', botId: host.botId, groupId: 'read-group', title: '合成原稿',
  rootId: 'dlv:source', version: 1, createdAt: stamp, page: { content: '# 原稿\n\n合成正文。', simulated: true },
};
const detail = { deliverable: page, content: page.page.content, simulated: true, versions: [page] };
const revised = {
  ...page, id: 'dlv:edit', taskId: 'edit', version: 2, previousId: page.id,
  page: { content: '# 新稿\n\n合成修订正文。', simulated: true },
};
const admitted = {
  taskId: 'edit', runId: 'edit', botId: host.botId, origin: 'group', groupId: 'read-group', revision: 1,
  prompt: '请修改文档，补充风险', botSnapshot: host, history: [], status: 'succeeded', phase: '完成',
  maxRequests: 10, delayMs: 1, createdAt: stamp, updatedAt: stamp,
  pageReference: { id: page.id, version: 1, rootId: page.rootId, botId: host.botId, taskId: page.taskId,
    groupId: 'read-group', action: 'revise', content: '', title: '' },
};
const harness = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GroupConversation } from '/src/GroupConversation.tsx';
import '/src/styles.css';
const listing = ${JSON.stringify(listing)};
const detail = ${JSON.stringify(detail)};
window.pageUpdates = [];
window.pageCallbackAttempts = 0;
window.groupErrors = [];
const changed = () => {};
const update = page => {
  window.pageCallbackAttempts++;
  if (new URLSearchParams(location.search).has('callbackError')) throw new Error('合成Page回调失败');
  window.pageUpdates.push(page.id);
  document.getElementById('updates').textContent = String(window.pageUpdates.length);
};
const error = value => { window.groupErrors.push(value); };
function Harness() {
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(true);
  const [visit, setVisit] = useState(0);
  return <>
    <div style={{position: 'fixed', zIndex: 100, top: 0}}>
      <button onClick={() => setTick(value => value + 1)}>刷新夹具</button>
      <button onClick={() => setOpen(false)}>离开夹具</button>
      <button onClick={() => { setVisit(value => value + 1); setOpen(true); }}>重开夹具</button>
      <output id="updates">0</output>
    </div>
    {open && <GroupConversation key={visit} listing={listing} tick={tick} pageDetail={detail}
      computerLocal={false} onChanged={changed} onError={error} onPageUpdated={update}
      onOpenPage={changed} onPageRevisionAdmitted={changed} onClosePage={changed} onExportPage={async () => {}}
      onDecideCommand={async () => {}} onStopCommand={async () => {}} />}
  </>;
}
const strict = new URLSearchParams(location.search).has('strict');
createRoot(document.getElementById('root')).render(strict ? <React.StrictMode><Harness /></React.StrictMode> : <Harness />);
`;
const server = await createServer({
  configFile: false, root, cacheDir: join(dir, 'vite-cache'), server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'group-read-fixture',
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== '/__group_read_ui') return next();
        res.setHeader('content-type', 'text/html');
        res.end('<meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div>'
          + '<script type="module" src="/__group_read_ui.tsx"></script>');
      });
    },
    resolveId(id) { if (id === '/__group_read_ui.tsx') return join(root, '__group_read_ui.tsx'); },
    load(id) { if (id === join(root, '__group_read_ui.tsx')) return harness; },
  }],
});
const report = { synthetic: true, mockApi: true, cases: [], failures: [], errors: [] };
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  browser = await chromium.launch();
  for (const scenario of ['newer-shown', 'unmounted', 'reopened', 'strict-pending', 'strict-shown', 'page-callback-error']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const browserPage = await context.newPage();
    browserPage.on('pageerror', error => report.errors.push(error.message));
    let edited = false;
    let held = false;
    let captured;
    let release;
    let finished;
    let request;
    let posts = 0;
    let initialReads = 0;
    let latestCaptured;
    let latestRelease;
    let latestFinished;
    let latestRequest;
    const strict = scenario.startsWith('strict-');
    const latestReady = new Promise(resolveReady => { latestCaptured = resolveReady; });
    const latestAllowed = new Promise(resolveAllowed => { latestRelease = resolveAllowed; });
    const latestDone = new Promise(resolveDone => { latestFinished = resolveDone; });
    const ready = new Promise(resolveReady => { captured = resolveReady; });
    const allowed = new Promise(resolveAllowed => { release = resolveAllowed; });
    const done = new Promise(resolveDone => { finished = resolveDone; });
    await browserPage.route('**/api/groups/read-group/attachments', route => route.fulfill({ json: { attachments: [] } }));
    await browserPage.route('**/api/groups/read-group/messages', async route => {
      assert.equal(route.request().method(), 'POST');
      posts++;
      edited = true;
      await route.fulfill({ status: 202, json: admitted });
    });
    await browserPage.route('**/api/groups/read-group/chat', async route => {
      const payload = { ...listing, messages: [], tasks: edited ? [admitted] : [], delegatedTasks: [],
        proposals: [], commands: [], deliverables: [], pages: edited ? [page, revised] : [page], questions: [], hasMore: false };
      if (strict) initialReads++;
      if ((edited || (strict && initialReads === 1)) && !held) {
        held = true;
        request = route.request();
        captured();
        await allowed;
        if (strict) await route.fulfill({ status: 503, json: { error: 'StrictMode旧初始化读取失败' } });
        else await route.fulfill({ json: payload });
        finished();
      } else {
        if (strict && initialReads === 2) {
          latestRequest = route.request();
          latestCaptured();
          if (scenario === 'strict-pending') await latestAllowed;
        }
        await route.fulfill({ json: payload });
        if (strict) latestFinished();
      }
    });
    try {
      const query = strict ? '?strict=1' : scenario === 'page-callback-error' ? '?callbackError=1' : '';
      await browserPage.goto(`http://127.0.0.1:${address.port}/__group_read_ui${query}`);
      await browserPage.locator('.page-stage').waitFor();
      if (strict) {
        await Promise.all([capturedRead(ready), capturedRead(latestReady)]);
        if (scenario === 'strict-shown') await browserPage.locator('.group-message .page-card').waitFor({ state: 'attached' });
        const arrived = browserPage.waitForResponse(response => response.request() === request);
        release();
        await Promise.all([done, arrived]);
        await (await arrived).finished();
        await browserPage.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
        const beforeLatest = await browserPage.evaluate(() => [...window.groupErrors]);
        if (scenario === 'strict-pending') {
          const newest = browserPage.waitForResponse(response => response.request() === latestRequest);
          latestRelease();
          await Promise.all([latestDone, newest]);
          await (await newest).finished();
        }
        const errors = await browserPage.evaluate(() => window.groupErrors);
        const result = { scenario, strict: true, reads: initialReads, beforeLatest, errors, posts };
        report.cases.push(result);
        if (initialReads < 2 || beforeLatest.length || errors.length || posts) report.failures.push(scenario);
        await browserPage.screenshot({ path: join(out, `group-read-ui-${scenario}.png`) });
        continue;
      }
      await browserPage.locator('#chat-composer').fill(admitted.prompt);
      await browserPage.getByRole('button', { name: '发送消息', exact: true }).click();
      await capturedRead(ready);
      if (scenario === 'newer-shown') {
        await browserPage.getByRole('button', { name: '刷新夹具', exact: true }).click();
        await browserPage.waitForFunction(() => window.pageUpdates.length === 1);
      } else if (scenario !== 'page-callback-error') {
        await browserPage.getByRole('button', { name: '离开夹具', exact: true }).click();
        await browserPage.locator('.group-conversation').waitFor({ state: 'detached' });
        if (scenario === 'reopened') {
          await browserPage.getByRole('button', { name: '重开夹具', exact: true }).click();
          await browserPage.locator('#chat-composer').fill('新访问草稿');
        }
      }
      const arrived = browserPage.waitForResponse(response => response.request() === request);
      release();
      await Promise.all([done, arrived]);
      await (await arrived).finished();
      await browserPage.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
      const updates = await browserPage.evaluate(() => window.pageUpdates);
      const errors = await browserPage.evaluate(() => window.groupErrors);
      const inputEnabled = scenario === 'unmounted' ? true : await browserPage.locator('#chat-composer').isEnabled();
      const draft = scenario === 'reopened' ? await browserPage.locator('#chat-composer').inputValue() : '';
      const expectedUpdates = scenario === 'newer-shown' ? 1 : 0;
      const callbackAttempts = await browserPage.evaluate(() => window.pageCallbackAttempts);
      const result = { scenario, updates, errors, posts, inputEnabled, draft, callbackAttempts };
      report.cases.push(result);
      const expectedErrors = scenario === 'page-callback-error' ? ['合成Page回调失败'] : [];
      if (updates.length !== expectedUpdates || JSON.stringify(errors) !== JSON.stringify(expectedErrors)
        || posts !== 1 || !inputEnabled || (scenario === 'reopened' && draft !== '新访问草稿')
        || (scenario === 'page-callback-error' && callbackAttempts !== 1)) report.failures.push(scenario);
      await browserPage.screenshot({ path: join(out, `group-read-ui-${scenario}.png`) });
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  await server.close();
  await writeFile(join(out, 'group-read-ui.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exitCode = report.failures.length || report.errors.length ? 1 : 0;
