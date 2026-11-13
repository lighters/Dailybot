// Actual StrictMode GoalsPanel; synthetic read DTOs/events, not runtime or real-model evidence.
import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const out = resolve(process.argv[2]);
await mkdir(out, { recursive: true });
const repo = await realpath('.');
const title = `SOURCE-READ-BLOCK-${'T'.repeat(35)}`;
const prompt = `请核对 https://source.example.invalid/${'A'.repeat(120)}`;
assert(title.length <= 60 && prompt.length <= 200);
const report = { synthetic: true, mockApi: true, checks: [], errors: [] };
const harness = String.raw`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {GoalsPanel} from '/src/GoalsPanel.tsx';
import {SidePanel} from '/src/SidePanel.tsx';
import '/src/styles.css';
import '/src/details.css';
const stamp='2026-11-13T01:00:00Z';
const goal={goalId:'goal',botId:'bot',title:'确切提问的目标',status:'active',revision:1,doneWhen:'用户确认',
 deliverable:'报告',nextStep:'第一期',sourceTaskId:'source',createdAt:stamp,updatedAt:stamp};
class Events{
 static OPEN=1;
 readyState=1;
 handlers=new Map();
 constructor(){window.events=this;}
 addEventListener(type,callback){this.handlers.set(type,callback);}
 close(){}
}
window.EventSource=Events;
window.questionEvent=()=>window.events.handlers.get('events')?.({data:JSON.stringify([
 {seq:Date.now(),type:'question.updated',botId:'bot',taskId:'run',data:{status:'dismissed'},createdAt:stamp}
])});
window.executionEvent=status=>window.events.handlers.get('events')?.({data:JSON.stringify([
 {seq:Date.now(),type:'task.updated',botId:'bot',taskId:'run',data:{status},createdAt:stamp}
])});
window.disconnect=()=>window.events.onerror?.();
const loadProgress=async()=>{
 const r=await fetch('/__pending');
 const v=await r.json();
 if(!r.ok)throw new Error(v.error);
 return v;
};
createRoot(document.getElementById('root')).render(<React.StrictMode><SidePanel section="goals" onClose={()=>{}}>
 <GoalsPanel goals={[goal]} bots={[{botId:'bot',name:'合成作者'}]} busy={false}
 onAct={async()=>{}} onLink={async()=>{}} onOpenChat={()=>{}} loadPlans={async()=>[]}
 loadProgress={loadProgress} onOpenRun={(botId,taskId)=>{window.opened={botId,taskId};}}/>
</SidePanel></React.StrictMode>);
`;
const vite = await createServer({ configFile: false, root: join(repo, 'web'), cacheDir: join(out, 'vite-cache'),
  server: { host: '127.0.0.1', port: 0, fs: { allow: [repo, await realpath(join(repo, 'node_modules'))] } },
  plugins: [{ name: 'pending-question-fixture', configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url !== '/__pending_ui') return next();
      response.setHeader('content-type', 'text/html');
      response.end('<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'
        + '<script type="module" src="/__pending_ui.tsx"></script>');
    });
  }, resolveId(id) { if (id === '/__pending_ui.tsx') return join(repo, 'web/__pending_ui.tsx'); },
  load(id) { if (id === join(repo, 'web/__pending_ui.tsx')) return harness; } }],
});
let browser;
let pending = true;
let executionStatus = 'succeeded';
let legacy = false;
let failed = false;
let reads = 0;
const dto = () => ({ goalId: 'goal', runs: [{ taskId: 'run', goalRevision: 1, createdAt: '2026-11-13T01:00:00Z',
  status: executionStatus, live: false, kind: 'revision',
  ...(pending && !legacy ? { pendingQuestion: { questionId: 'question', title, prompts: [prompt] } } : {}) }] });
try {
  await vite.listen();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => report.errors.push(error.message));
  await page.route('**/__pending', route => {
    reads++;
    return route.fulfill({ status: failed ? 503 : 200, json: failed ? { error: '合成读取失败' } : dto() });
  });
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/__pending_ui`);
  await page.getByRole('button', { name: /确切提问的目标/u }).click();
  const row = page.locator('.goal-run');
  await row.getByText(/等你回答/u).waitFor();
  // Connected polling is 30s: a missing question event must fail within this check's 5s deadline.
  await page.evaluate(() => window.events.onopen?.());
  assert.equal(await row.getByText(/已完成/u).count(), 0);
  assert((await row.innerText()).includes(prompt));
  for (const width of [1280, 1920, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await page.locator('.panel-scroll').evaluate(element => { element.scrollTop = 0; });
    const firstScreen = await row.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const section = element.closest('.goal-runs');
      const heading = section.querySelector('h3').getBoundingClientRect();
      const button = element.querySelector('button').getBoundingClientRect();
      const view = section.closest('.panel-scroll').getBoundingClientRect();
      return heading.top >= view.top && rect.bottom <= Math.min(innerHeight, view.bottom)
        && button.top >= view.top && button.bottom <= Math.min(innerHeight, view.bottom);
    });
    assert(firstScreen, `${width}: pending summary and original record action must be visible without scrolling`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: join(out, `pending-long-${width}.png`) });
  }
  report.checks.push('valid long card title and URL wrap in the original row at three widths without truncation');
  const open = row.getByRole('button', { name: '查看记录', exact: true });
  await open.focus();
  await open.evaluate(element => { window.savedRunButton = element; });
  for (const [status, label] of [['failed', '失败'], ['running', '运行中']]) {
    executionStatus = status;
    await page.evaluate(value => window.executionEvent(value), status);
    await row.getByText(new RegExp(`${label} · 等你回答`)).waitFor();
    assert((await row.innerText()).includes(prompt));
    assert(await page.evaluate(() => window.savedRunButton === document.activeElement && window.savedRunButton.isConnected));
    await page.screenshot({ path: join(out, `pending-${status}-375.png`) });
    report.checks.push(`${status} execution remains visible beside the actionable question and keeps the record button`);
  }
  executionStatus = 'succeeded';
  pending = false;
  await page.evaluate(() => window.questionEvent());
  await row.getByText(/已完成/u).waitFor();
  assert.equal(await row.getByText(/等你回答/u).count(), 0);
  assert(await page.evaluate(() => window.savedRunButton === document.activeElement && window.savedRunButton.isConnected));
  report.checks.push('question.updated alone removes a handled card while preserving the same focused record button');
  pending = true;
  legacy = true;
  const legacyRead = page.waitForResponse(response => response.url().endsWith('/__pending'));
  await page.evaluate(() => window.questionEvent());
  await legacyRead;
  await page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
  assert.equal(await row.getByText(/等你回答/u).count(), 0);
  await open.press('Enter');
  assert.deepEqual(await page.evaluate(() => window.opened), { botId: 'bot', taskId: 'run' });
  report.checks.push('legacy DTO keeps its actual status and the original taskId-only record route');
  failed = true;
  await page.evaluate(() => window.questionEvent());
  await page.getByRole('alert').filter({ hasText: '最近运行暂时无法读取' }).waitFor();
  const before = reads;
  failed = false;
  legacy = false;
  await page.evaluate(() => window.disconnect());
  await row.getByText(/等你回答/u).waitFor();
  assert(reads > before);
  assert.equal(await page.getByRole('alert').count(), 0);
  report.checks.push('read failure withdraws stale pending data and disconnected polling recovers the actual card');
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.errors.push(error instanceof Error ? error.message : String(error));
} finally {
  if (browser) await browser.close();
  await vite.close();
  await writeFile(join(out, 'goal-pending-ui.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report));
process.exitCode = report.errors.length ? 1 : 0;
