// Source component evidence: actual read-only product HTTP, React.StrictMode, controlled read/event timing.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';

const seed = JSON.parse(process.argv[2]);
const out = resolve(process.argv[3]);
const backend = process.env.DAILYBOT_E2E_BASE;
assert(backend && /^http:\/\/127\.0\.0\.1:\d+$/u.test(backend));
await mkdir(out, { recursive: true });
const repo = await realpath('.');
const { chromium } = createRequire(import.meta.url)(process.env.DAILYBOT_E2E_PLAYWRIGHT ?? 'playwright-core');
const report = { synthetic: true, strictMode: true, sourceComponent: true, actualReadOnlyHttp: true, checks: [], errors: [] };
const harness = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {BotDetails} from '/src/BotDetails.tsx';
import {SidePanel} from '/src/SidePanel.tsx';
import '/src/styles.css';
import '/src/details.css';
const listed=await fetch('/api/bots').then(r=>r.json());
class Events{
 static OPEN=1;readyState=1;handlers=new Map();
 constructor(){window.events=this;}
 addEventListener(type,callback){this.handlers.set(type,callback);}
 close(){}
}
window.EventSource=Events;
window.detailsEvent=botId=>window.events.handlers.get('events')?.({data:JSON.stringify([
 {seq:Date.now(),type:'routine.updated',botId,data:{},createdAt:new Date().toISOString()}
])});
function Fixture(){
 const [id,setId]=React.useState(${JSON.stringify(seed.a.botId)});
 window.setFixtureBot=setId;
 return <SidePanel section="assistant" onClose={()=>{}}><BotDetails
 bot={listed.bots.find(bot=>bot.botId===id)} tasks={[]} onCancelTask={()=>{}}/></SidePanel>;
}
createRoot(document.getElementById('root')).render(<React.StrictMode><Fixture/></React.StrictMode>);
`;
const vite = await createServer({
  configFile: false, root: join(repo, 'web'), cacheDir: join(out, 'vite-cache'),
  server: { host: '127.0.0.1', port: 0, proxy: { '/api': backend },
    fs: { allow: [repo, await realpath(join(repo, 'node_modules'))] } },
  plugins: [{ name: 'details-read-fixture', configureServer(server) {
    server.middlewares.use((request, response, next) => {
      if (request.url !== '/__details_ui') return next();
      response.setHeader('content-type', 'text/html');
      response.end('<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>'
        + '<script type="module" src="/__details_ui.tsx"></script>');
    });
  }, resolveId(id) { if (id === '/__details_ui.tsx') return join(repo, 'web/__details_ui.tsx'); },
  load(id) { if (id === join(repo, 'web/__details_ui.tsx')) return harness; } }],
});
let browser;
try {
  await vite.listen();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => report.errors.push(error.message));
  let mode = 'initial';
  let reads = 0;
  const held = [];
  await page.route(`**/api/bots/${seed.a.botId}/details`, async route => {
    reads++;
    if (mode === 'fail') return route.fulfill({ status: 503, json: { error: '新读取合成失败' } });
    if (mode !== 'hold' && !(mode === 'initial' && reads <= 2)) return route.fallback();
    const response = await route.fetch();
    return new Promise(accept => held.push(async failure => {
      if (failure) await route.fulfill({ status: 503, json: { error: '旧读取合成失败' } });
      else await route.fulfill({ response });
      accept();
    }));
  });
  const until = async (read, label) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (await read()) return;
      await new Promise(accept => setTimeout(accept, 20));
    }
    throw Error(label);
  };
  const event = () => page.evaluate(id => window.detailsEvent(id), seed.a.botId);
  const release = async failure => { await Promise.all(held.splice(0).map(finish => finish(failure))); };
  const toggle = bot => page.getByRole('switch', { name: new RegExp(bot.planName) });
  const frame = () => page.evaluate(() => new Promise(accept => requestAnimationFrame(() => requestAnimationFrame(accept))));
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/__details_ui`);
  await toggle(seed.a).waitFor();
  await until(() => held.length === 2, 'StrictMode first setup reads were held');
  // A five-second assertion cannot be rescued by the connected thirty-second poll.
  await page.evaluate(() => window.events.onopen?.());
  await toggle(seed.a).focus();
  await toggle(seed.a).evaluate(node => { window.detailsSwitch = node; });
  mode = 'pass';
  await release(true);
  await frame();
  assert.equal(await page.locator('.details-error').count(), 0);
  assert(await page.evaluate(() => document.activeElement === window.detailsSwitch));
  report.checks.push('StrictMode old setup failures do not affect the current accepted snapshot or focus');

  mode = 'hold';
  await event();
  await until(() => held.length > 0, 'old read held');
  mode = 'fail';
  await event();
  await page.locator('.details-error').filter({ hasText: '新读取合成失败' }).waitFor();
  mode = 'pass';
  await release(false);
  await frame();
  assert((await page.locator('.details-error').textContent()).includes('新读取合成失败'));
  await event();
  await until(async () => await page.locator('.details-error').count() === 0, 'accepted event read recovery');
  report.checks.push('old success cannot clear a newer failure; accepted event read alone clears its own error');

  mode = 'hold';
  await event();
  await until(() => held.length > 0, 'ABA old read held');
  await page.evaluate(id => window.setFixtureBot(id), seed.b.botId);
  await toggle(seed.b).waitFor();
  mode = 'pass';
  await page.evaluate(id => window.setFixtureBot(id), seed.a.botId);
  await toggle(seed.a).waitFor();
  await toggle(seed.a).focus();
  await toggle(seed.a).evaluate(node => { window.detailsSwitch = node; });
  await release(true);
  await frame();
  assert.equal(await page.locator('.details-error').count(), 0);
  assert(await page.evaluate(() => document.activeElement === window.detailsSwitch && window.detailsSwitch.isConnected));
  report.checks.push('AB/ABA component visits reject the previous visit read and keep the current switch DOM/focus');
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.errors.push(error.message);
} finally {
  await browser?.close();
  await vite.close();
  await writeFile(join(out, 'botdetails-read-ui.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify({ checks: report.checks.length, errors: report.errors }));
process.exitCode = report.errors.length ? 1 : 0;
