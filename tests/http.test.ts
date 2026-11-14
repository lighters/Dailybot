import { afterEach, expect, test } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer, webRootFor } from '../src/api/routes.js';
let dir: string; let app: Application; let server: Awaited<ReturnType<typeof createHttpServer>>;
afterEach(async () => { await server?.close(); await app?.close(); if (dir) await rm(dir, { recursive: true, force: true }); });
test('API creates a bot and sends independent persisted messages; validates scope and retries', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-http-'));
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  server = await createHttpServer(app);
  const create = { name: 'HTTP 小会', requestId: 'create' };
  const response = await server.inject({ method: 'POST', url: '/api/bots', payload: create });
  expect(response.statusCode).toBe(201); const bot = response.json().bot;
  expect((await server.inject({ method: 'POST', url: '/api/bots', payload: create })).json().bot.botId).toBe(bot.botId);
  const send = await server.inject({ method: 'POST', url: `/api/bots/${bot.botId}/messages`, payload: { content: '帮我准备周会', requestId: 'msg' } });
  expect(send.statusCode).toBe(202); await app.waitForTask(send.json().taskId);
  const chat = (await server.inject(`/api/bots/${bot.botId}/chat`)).json();
  expect(chat.messages.filter((m: any) => m.role === 'user')).toHaveLength(1);
  expect(chat.messages.at(-1).content).toContain('模拟模式');
  expect((await server.inject({ method: 'POST', url: '/api/bots', payload: { name: 123, requestId: 'bad' } })).statusCode).toBe(400);
  expect((await server.inject('/api/bots/missing/chat')).statusCode).toBe(404);
});
test('local API rejects cross-origin mutations and forged host names', async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-http-'));
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true }); server = await createHttpServer(app);
  expect((await server.inject({ method: 'POST', url: '/api/bots', headers: { origin: 'https://evil.example' }, payload: { name: '拒绝', requestId: 'bad' } })).statusCode).toBe(403);
  expect((await server.inject({ url: '/api/bots', headers: { host: 'evil.example' } })).statusCode).toBe(403);
});
test('calendar plans and model budgets are validated and persisted through the public API',async()=>{
 dir=await mkdtemp(join(tmpdir(),'dailybot-http-plans-'));
 app=await openApplication({dataDir:dir,delayMs:1,testSimulation:true});
 server=await createHttpServer(app);
 const budget=await server.inject({method:'POST',url:'/api/models/budget',payload:{dailyLiveRequests:27,perTaskRequests:4}});expect(budget.statusCode).toBe(200);expect(budget.json().budget.dailyLiveRequests).toBe(27);
 expect((await server.inject({method:'POST',url:'/api/models/budget',payload:{dailyLiveRequests:-1,perTaskRequests:4}})).statusCode).toBe(400);
 const bot=app.bots.list()[0];const url=`/api/bots/${bot.botId}/routines`;
 const created=await server.inject({method:'POST',url,payload:{name:'周会',prompt:'准备议程',requestId:'calendar',schedule:{kind:'calendar',timeZone:'Asia/Shanghai',weekdays:[4],times:['14:00']}}});expect(created.statusCode).toBe(201);
 const r=created.json();expect((await server.inject({method:'PATCH',url:`${url}/${r.id}`,payload:{expectedRevision:r.revision,patch:{schedule:{kind:'calendar',timeZone:'Asia/Shanghai',weekdays:[4],times:['15:00']}}}})).statusCode).toBe(200);
 expect((await server.inject({method:'DELETE',url:`${url}/${r.id}`,payload:{expectedRevision:r.revision}})).statusCode).toBe(409);
 expect((await server.inject({method:'POST',url,payload:{name:'错误时间',prompt:'准备',requestId:'bad-time',schedule:{kind:'calendar',timeZone:'Asia/Shanghai',weekdays:[1],times:['25:00']}}})).statusCode).toBe(400);
 const task=app.tasks.send(bot.botId,'你好','budget-snapshot');expect(task.maxRequests).toBe(4);
});

test('serves the web index when the working directory is elsewhere', async () => {
  const webDir = webRootFor(new URL('../src/api/routes.ts', import.meta.url).href);
  const fixture = !existsSync(webDir);
  if (fixture) {
    await mkdir(webDir, { recursive: true });
    await writeFile(join(webDir, 'index.html'), '<!doctype html><title>fixture</title>');
  }
  const original = process.cwd();
  dir = await mkdtemp(join(tmpdir(), 'dailybot-http-cwd-'));
  app = await openApplication({ dataDir: dir, delayMs: 5, testSimulation: true });
  try {
    process.chdir(dir);
    server = await createHttpServer(app);
    const response = await server.inject('/');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
  } finally {
    process.chdir(original);
    if (fixture) await rm(webDir, { recursive: true, force: true });
  }
});

test('webRootFor resolves dist/web for the compiled server layout', () => {
  const compiled = new URL('file:///payload/dist/server/api/routes.js').href;
  expect(webRootFor(compiled)).toBe('/payload/dist/web');
});
