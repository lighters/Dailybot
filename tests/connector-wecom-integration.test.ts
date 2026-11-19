import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type AppOptions, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { BotDefinition } from '../src/contracts/domain.js';
import { EXTERNAL_ACTION, type ExternalAction } from '../src/connectors/framework/actions.js';
import { wecomCliPlugin } from '../src/connectors/plugins/wecom/index.js';
import { managedWecomFixture } from './fixtures/wecom/managed-cli.js';

const FAKE_CLI = fileURLToPath(new URL('./fixtures/wecom/fake-wecom-cli.mjs', import.meta.url));
const WAIT_MS = 10_000;
const SEND_PROMPT = '在项目群发消息：明天停会';
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

let dir: string;
let app: Application | undefined;
let seq = 0;
const results: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-wecom-e2e-'));
  results.length = 0;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function turn(message: ReturnType<typeof fauxAssistantMessage>): FauxResponseFactory {
  return async (context: Context) => {
    const last = context.messages.at(-1);
    if (last?.role === 'toolResult') results.push(last.content.map(p => (p.type === 'text' ? p.text : '')).join(''));
    return message;
  };
}
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  turn(fauxAssistantMessage(fauxToolCall(name, args, { id: `w-${seq++}` }), { stopReason: 'toolUse' }));
const say = (text: string) => turn(fauxAssistantMessage(fauxText(text)));

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-w',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

async function open(handle: FauxProviderHandle, setup: Pick<AppOptions, 'testWecomCliRelease' | 'connectorFetch'> = {}) {
  const dataDir = join(dir, 'app');
  const plugins = [wecomCliPlugin];
  app = await openApplication({ ...setup, dataDir, delayMs: 1, testProviders: [handle.provider], connectorPlugins: plugins });
  const server = await createHttpServer(app);
  const main = app.bots.list().find(bot => bot.isMain) as BotDefinition;
  return { application: app, server, main, stateDir: (id: string) => join(dataDir, 'connector-state', id) };
}

function installWecom(server: Awaited<ReturnType<typeof createHttpServer>>) {
  return server.inject({ method: 'POST', url: '/api/connectors/wecom/install', payload: { fields: { program: FAKE_CLI } } });
}

async function sendCalls(stateDir: string): Promise<string[]> {
  const text = await readFile(join(stateDir, 'calls.jsonl'), 'utf8').catch(() => '');
  return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line).command);
}

describe('WeCom connector end to end', () => {
  it('an unauthorized wecom-cli install is refused with the scan-in instructions and saves nothing', async () => {
    const { server, stateDir } = await open(fake());
    await mkdir(stateDir('wecom'), { recursive: true });
    await writeFile(join(stateDir('wecom'), 'scenario.json'), JSON.stringify({ auth: 'unauthorized' }));
    const install = await installWecom(server);
    expect(install.statusCode).toBe(401);
    expect(install.json().error).toContain('扫码登录');
    const catalog = await server.inject({ method: 'GET', url: '/api/connectors' });
    const entries: { id: string; install?: unknown }[] = catalog.json().connectors;
    expect(entries.find(entry => entry.id === 'wecom')).toMatchObject({ id: 'wecom' });
    expect(entries.find(entry => entry.id === 'wecom')?.install).toBeUndefined();
    await server.close();
  });

  it('reads a granted doc, and sends to a granted chat only after the card is confirmed, once', async () => {
    const handle = fake();
    handle.appendResponses([
      call('wecom_read_doc', { page: 'page:doc_1' }),
      // A granted page id is not a chat: the send tool only takes its own kind.
      call('wecom_send_message', { chat: 'page:doc_1', text: '明天停会', instruction: SEND_PROMPT }),
      call('wecom_send_message', { chat: 'chat:wr_group_1', text: '明天停会', instruction: SEND_PROMPT }),
      say('已生成确认卡'),
    ]);
    const { application, server, main, stateDir } = await open(handle);
    const install = await installWecom(server);
    expect(install.statusCode, install.body).toBe(200);
    const grant = await server.inject({
      method: 'PUT',
      url: `/api/bots/${main.botId}/connectors/wecom`,
      payload: { resources: ['chat:wr_group_1', 'page:doc_1'] },
    });
    expect(grant.statusCode, grant.body).toBe(200);

    const task = application.tasks.send(main.botId, SEND_PROMPT, `we-${seq++}`);
    await application.waitForTask(task.taskId, WAIT_MS);
    expect(results[0]).toContain('本周完成：接入企业微信');
    expect(results[1]).toContain('没有授权给当前助手');
    expect(await sendCalls(stateDir('wecom'))).not.toContain('message aibot send');

    const cards = application.proposals.listForTask(task.taskId);
    expect(cards).toHaveLength(1);
    const [card] = cards;
    expect(card).toMatchObject({ tool: 'connector_write', status: 'pending' });
    const confirm = () => server.inject({ method: 'POST', url: `/api/proposals/${card.proposalId}/confirm`, payload: { requestId: 'r1' } });
    expect((await confirm()).json()).toMatchObject({ status: 'confirmed' });
    expect((await confirm()).statusCode).toBe(200);
    expect((await sendCalls(stateDir('wecom'))).filter(command => command === 'message aibot send')).toHaveLength(1);
    // WeCom returns no message id: the receipt is empty but still a recorded success.
    const actions = application.store.list<ExternalAction>(EXTERNAL_ACTION);
    expect(actions.map(action => [action.status, action.receipt])).toEqual([['succeeded', { id: '', url: '' }]]);
    await server.close();
  });

  it('a long doc the CLI saves under its state directory reaches the model through the host, and the file is gone', async () => {
    const handle = fake();
    handle.appendResponses([call('wecom_read_doc', { page: 'page:doc_1' }), say('读完了')]);
    const { application, server, main, stateDir } = await open(handle);
    expect((await installWecom(server)).statusCode).toBe(200);
    const grant = { method: 'PUT' as const, url: `/api/bots/${main.botId}/connectors/wecom`, payload: { resources: ['page:doc_1'] } };
    expect((await server.inject(grant)).statusCode).toBe(200);
    const saves = { file: 'tmp/doc_1.md', text: '写在文件里的长正文' };
    const doc = { name: '长文', url: 'https://doc.weixin.qq.com/doc/doc_1', file_path: '$FILE', saves };
    await writeFile(join(stateDir('wecom'), 'scenario.json'), JSON.stringify({ responses: { 'doc contents get': doc } }));

    const task = application.tasks.send(main.botId, '读一下长文', `we-${seq++}`);
    await application.waitForTask(task.taskId, WAIT_MS);
    expect(results[0]).toContain('写在文件里的长正文');
    expect(results[0]).not.toContain(stateDir('wecom'));
    await expect(readFile(join(stateDir('wecom'), 'tmp', 'doc_1.md'))).rejects.toThrow();
    await server.close();
  });

  it('requires confirmation before one verified download and continues to the QR without another start', async () => {
    const fixture = await managedWecomFixture(dir);
    const { application, server, stateDir } = await open(fake(), {
      connectorFetch: fixture.fetcher, testWecomCliRelease: fixture.release,
    });
    const login = '/api/connectors/wecom/login';
    const start = (installOfficialCli?: boolean) =>
      server.inject({ method: 'POST', url: login, payload: { fields: {}, installOfficialCli } });
    try {
      const offer = await start();
      expect(offer.statusCode, offer.body).toBe(502);
      expect(offer.json()).toMatchObject({ code: 'WECOM_CLI_SETUP_REQUIRED' });
      const custom = await server.inject({
        method: 'POST', url: login, payload: { fields: { program: join(dir, 'wrong-cli') }, installOfficialCli: true },
      });
      expect(custom.statusCode).toBe(400);
      expect(fixture.requests).toEqual([]);
      const approved = await start(true);
      expect(approved.statusCode, approved.body).toBe(200);
      expect(fixture.requests).toEqual([fixture.release.url]);
      await vi.waitFor(() => expect(application.connectors.loginView('wecom').state).toBe('waiting_for_scan'), { timeout: WAIT_MS });
      const qr = await server.inject({ method: 'GET', url: `${login}/qr` });
      expect(qr.statusCode).toBe(200);
      expect(qr.headers['content-type']).toBe('image/png');
      const generations = join(stateDir('wecom'), 'generations');
      const [generation] = await readdir(generations);
      await writeFile(join(generations, generation, 'auth', 'scanned'), '');
      await vi.waitFor(() => expect(application.connectors.installed('wecom')?.status).toBe('connected'), { timeout: WAIT_MS });
      expect((await start()).statusCode).toBe(200);
      expect(fixture.requests).toEqual([fixture.release.url]);
    } finally {
      await server.inject({ method: 'DELETE', url: login });
      await server.close();
    }
  });

  it('lets a reopened form read installation progress and its failure without another download', async () => {
    const fixture = await managedWecomFixture(dir);
    let markDownload!: () => void;
    let release!: (response: Response) => void;
    const downloaded = new Promise<void>(resolve => { markDownload = resolve; });
    const response = new Promise<Response>(resolve => { release = resolve; });
    const { server } = await open(fake(), {
      testWecomCliRelease: fixture.release,
      connectorFetch: () => { markDownload(); return response; },
    });
    const login = '/api/connectors/wecom/login';
    const reading = new Promise<void>(resolve => {
      server.addHook('onRequest', async request => {
        if (request.method === 'GET' && request.url === login) setImmediate(resolve);
      });
    });
    const start = Promise.resolve(server.inject({ method: 'POST', url: login, payload: { fields: {}, installOfficialCli: true } }));
    try {
      await downloaded;
      const status = Promise.resolve(server.inject({ method: 'GET', url: login }));
      await reading;
      release(new Response(null, { status: 503 }));
      expect((await status).json()).toMatchObject({ state: 'installing', qr: false });
      expect((await start).statusCode).toBe(502);
      const failed = await server.inject({ method: 'GET', url: login });
      expect(failed.json()).toMatchObject({ state: 'failed', qr: false, message: expect.stringContaining('安装失败') });
    } finally {
      release(new Response(null, { status: 503 }));
      await server.close();
    }
  });

  it('closes the keep-alive connection when host shutdown interrupts an approved installation', async () => {
    const fixture = await managedWecomFixture(dir);
    let markDownload!: () => void;
    const downloading = new Promise<void>(resolve => { markDownload = resolve; });
    const { application, server } = await open(fake(), {
      testWecomCliRelease: fixture.release,
      connectorFetch: async () => {
        markDownload();
        return new Response(new ReadableStream<Uint8Array>());
      },
    });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    const login = fetch(`${address}/api/connectors/wecom/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', connection: 'keep-alive' },
      body: JSON.stringify({ fields: {}, installOfficialCli: true }),
      signal: AbortSignal.timeout(WAIT_MS),
    });
    try {
      await Promise.race([downloading, login.then(() => { throw new Error('扫码请求在开始下载前结束'); })]);
      const closing = Promise.all([server.close(), application.connectors.close()]);
      const response = await login;
      await response.json();
      expect(response.status).toBe(503);
      expect(response.headers.get('connection')).toBe('close');
      await closing;
    } finally {
      server.server.closeAllConnections();
      await Promise.all([server.close(), application.connectors.close()]);
    }
  });

  it('reports a missing WeCom CLI to Settings without leaving a login or removing terminal state', async () => {
    const { server, stateDir } = await open(fake());
    const wecom = stateDir('wecom');
    const program = join(dir, 'missing-wecom-cli');
    await mkdir(wecom, { recursive: true });
    await writeFile(join(wecom, 'terminal-state'), 'keep');
    const login = '/api/connectors/wecom/login';
    try {
      const response = await server.inject({ method: 'POST', url: login, payload: { fields: { program } } });
      expect(response.statusCode, response.body).toBe(502);
      expect(response.json().error).toContain('未找到企业微信连接组件');
      expect(response.body).not.toContain(program);
      expect((await server.inject({ method: 'GET', url: login })).json()).toMatchObject({ state: 'idle', qr: false });
      expect(await readdir(join(wecom, 'generations'))).toEqual([]);
      expect(await readFile(join(wecom, 'terminal-state'), 'utf8')).toBe('keep');
    } finally {
      await server.close();
    }
  });

  it('reopening Settings during the CLI version check reads the same login once it is prepared', async () => {
    const { server } = await open(fake());
    const login = '/api/connectors/wecom/login';
    const program = join(dir, 'gated-wecom-cli.mjs');
    const ready = join(dir, 'probe-ready');
    const release = join(dir, 'release-probe');
    await writeFile(program, `#!${process.execPath}
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
if (process.argv[2] === '--version') {
  await writeFile(${JSON.stringify(ready)}, '');
  while (!existsSync(${JSON.stringify(release)})) await wait(20);
  console.log('wecom-cli 1.3.4');
} else {
  await import(${JSON.stringify(FAKE_CLI)});
}
`, { mode: 0o700 });
    const reading = new Promise<void>(resolve => {
      server.addHook('onRequest', async request => {
        if (request.method === 'GET' && request.url === login) setImmediate(resolve);
      });
    });
    const start = Promise.resolve(server.inject({ method: 'POST', url: login, payload: { fields: { program } } }));
    try {
      await vi.waitFor(() => readFile(ready), { timeout: WAIT_MS });
      const reopened = Promise.resolve(server.inject({ method: 'GET', url: login }));
      await reading;
      await writeFile(release, '');
      const started = await start;
      expect(started.statusCode, started.body).toBe(200);
      expect(['starting', 'waiting_for_scan']).toContain((await reopened).json().state);
    } finally {
      await writeFile(release, '');
      await server.inject({ method: 'DELETE', url: login });
      await server.close();
    }
  });

  it('logs in from Settings with the QR the CLI writes, served only to this computer, then saves the install', async () => {
    const { application, server, stateDir } = await open(fake());
    await mkdir(stateDir('wecom'), { recursive: true });
    await writeFile(join(stateDir('wecom'), 'scenario.json'), JSON.stringify({ auth: 'unauthorized' }));
    const login = '/api/connectors/wecom/login';
    const start = { method: 'POST' as const, url: login, payload: { fields: { program: FAKE_CLI } } };
    const approveInstall = { method: 'POST' as const, url: login, payload: { fields: {}, installOfficialCli: true } };
    const routes = [start, approveInstall, { method: 'GET' as const, url: login }, { method: 'GET' as const, url: `${login}/qr` }];

    // A paired phone on the LAN reaches the API, but not the login, the QR or the state directory's path.
    const dataDir = join(dir, 'app');
    const lan = await createHttpServer(application, { dataDir, bindHost: '0.0.0.0', allowedHosts: ['192.168.1.8'] });
    const { secret } = JSON.parse(await readFile(join(dataDir, 'device-pairing.json'), 'utf8')) as { secret: string };
    const headers = { host: '192.168.1.8:4317', origin: 'http://192.168.1.8:4317' };
    const pair = { method: 'POST' as const, url: '/api/devices/pair', headers, payload: { secret } };
    const paired = await lan.inject({ ...pair, remoteAddress: '192.168.1.20' });
    const phone = { remoteAddress: '192.168.1.20', headers: { ...headers, cookie: String(paired.headers['set-cookie']).split(';')[0] } };
    for (const route of [...routes, { method: 'DELETE' as const, url: login }]) {
      const reply = await lan.inject({ ...route, ...phone });
      expect(reply.statusCode).toBe(403);
      expect(reply.json().error).toContain('这台电脑上');
    }
    const remote = await lan.inject({ method: 'GET', url: '/api/connectors', ...phone });
    expect(remote.statusCode, remote.body).toBe(200);
    expect(remote.body).not.toContain(stateDir('wecom'));
    await lan.close();
    const local: { id: string; login?: unknown }[] = (await server.inject({ method: 'GET', url: '/api/connectors' })).json().connectors;
    expect(local.find(entry => entry.id === 'wecom')?.login).toEqual({
      stateDir: stateDir('wecom'),
      terminal: `WECOM_CLI_CONFIG_DIR=${stateDir('wecom')} wecom-cli auth init`,
    });

    const started = await server.inject(start);
    expect(started.statusCode, started.body).toBe(200);
    expect((await server.inject(start)).statusCode).toBe(409);
    const view = async () => (await server.inject({ method: 'GET', url: login })).json();
    const until = async (state: string) => {
      const deadline = Date.now() + WAIT_MS;
      while ((await view()).state !== state && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    };
    await until('waiting_for_scan');
    const qr = await server.inject({ method: 'GET', url: `${login}/qr` });
    expect(qr.statusCode).toBe(200);
    expect(qr.headers).toMatchObject({ 'content-type': 'image/png', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    expect(qr.rawPayload.subarray(1, 4).toString('ascii')).toBe('PNG');
    const generations = join(stateDir('wecom'), 'generations');
    const [generation] = await readdir(generations);
    const active = join(generations, generation);
    const calls = (await readFile(join(active, 'auth', 'calls.jsonl'), 'utf8')).trim().split('\n');
    const qrFile = join(active, 'login-qr.png');
    expect(calls.map(line => JSON.parse(line).args)).toContainEqual(
      ['auth', 'init', '--noninteractive', '--no-browser', '--output-qrcode', qrFile]
    );

    await writeFile(join(active, 'auth', 'scanned'), '');
    await until('done');
    expect(await view()).toMatchObject({ state: 'done', qr: false });
    expect((await server.inject({ method: 'GET', url: `${login}/qr` })).statusCode).toBe(404);
    expect(application.connectors.installed('wecom')).toMatchObject({ status: 'connected', settings: { program: FAKE_CLI } });
    await server.close();
  });

  it('a calendar grant reads schedules but not meetings or contacts, and a mailbox grant reads none of them', async () => {
    const handle = fake();
    const window = { begin_time: '2026-10-22 00:00:00', end_time: '2026-10-23 23:59:59' };
    handle.appendResponses([
      call('wecom_list_meetings', { account: 'mailbox:me', ...window }),
      call('wecom_list_meetings', { account: 'account:calendar', ...window }),
      call('wecom_search_contacts', { account: 'account:calendar', keywords: ['张三'] }),
      call('wecom_list_meetings', { account: 'account:meetings', ...window }),
      call('wecom_list_schedules', { account: 'account:calendar', ...window }),
      say('好的'),
    ]);
    const { application, server, main, stateDir } = await open(handle);
    expect((await installWecom(server)).statusCode).toBe(200);
    const grant = (resources: string[]) =>
      server.inject({ method: 'PUT', url: `/api/bots/${main.botId}/connectors/wecom`, payload: { resources } });
    expect((await grant(['mailbox:me', 'account:calendar'])).statusCode).toBe(200);

    const task = application.tasks.send(main.botId, '我今天有哪些安排', `we-${seq++}`);
    await application.waitForTask(task.taskId, WAIT_MS);
    expect(results[0]).toContain('没有授权给当前助手');
    expect(results[1]).toContain('我的会议（含纪要与待办）没有授权给当前助手');
    expect(results[2]).toContain('通讯录（按姓名查人）没有授权给当前助手');
    expect(results[3]).toContain('没有授权给当前助手');
    expect(results[4]).toContain('站会');
    const commands = await sendCalls(stateDir('wecom'));
    expect(commands).not.toContain('meeting list');
    expect(commands).not.toContain('contact users search');
    await server.close();
  });
});
