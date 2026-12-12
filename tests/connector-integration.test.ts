import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Context } from '@earendil-works/pi-ai';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { allToolSpecs, visibleToolNames } from '../src/tools/registry.js';
import { DISCONNECT_PENDING, type BotDefinition, type TaskRecord } from '../src/contracts/domain.js';
import { REPEATED_REJECTION } from '../src/runtime/loop-guard.js';
import { EXTERNAL_ACTION, RECONCILE_SETTLE_MS, type ExternalAction } from '../src/connectors/framework/actions.js';
import { RESOURCE_INPUT_CHARACTERS } from '../src/connectors/framework/contract.js';
import { DEMO_TOKEN, demoPlugin, DemoService } from './fixtures/demo-connector.js';

const WAIT_MS = 10_000;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const COMMENT_PROMPT = '在 acme/widgets #1 下评论：已在 1.4.2 修复，请验证';

let dir: string;
let app: Application | undefined;
let service: DemoService;
let seq = 0;
const seen: string[] = [];
const results: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connector-e2e-'));
  service = new DemoService();
  seen.length = 0;
  results.length = 0;
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function fake(): FauxProviderHandle {
  return fauxProvider({
    provider: 'fake-c',
    models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost: { ...ZERO_COST, input: 1, output: 1 } }],
  });
}

// Every model turn records what it was given: the system prompt and tool list, the inputs, and the last tool result.
function turn(message: ReturnType<typeof fauxAssistantMessage>): FauxResponseFactory {
  return async (context: Context) => {
    seen.push(JSON.stringify(context.messages));
    const last = context.messages.at(-1);
    if (last?.role === 'toolResult') results.push(last.content.map(p => (p.type === 'text' ? p.text : '')).join(''));
    return message;
  };
}
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  turn(fauxAssistantMessage(fauxToolCall(name, args, { id: `c-${seq++}` }), { stopReason: 'toolUse' }));
const say = (text: string) => turn(fauxAssistantMessage(fauxText(text)));

async function open(handle: FauxProviderHandle): Promise<Application> {
  app = await openApplication({
    dataDir: join(dir, 'app'),
    delayMs: 1,
    testProviders: [handle.provider],
    connectorPlugins: [demoPlugin],
    connectorFetch: service.fetch,
  });
  return app;
}

async function installAndGrant(application: Application, resources = ['acme/widgets']) {
  const server = await createHttpServer(application);
  const main = application.bots.list().find(bot => bot.isMain) as BotDefinition;
  const install = await server.inject({ method: 'POST', url: '/api/connectors/demo/install', payload: { fields: { token: DEMO_TOKEN } } });
  expect(install.statusCode, install.body).toBe(200);
  const grant = await server.inject({ method: 'PUT', url: `/api/bots/${main.botId}/connectors/demo`, payload: { resources } });
  expect(grant.statusCode, grant.body).toBe(200);
  return { server, main };
}

function confirmCard(server: Awaited<ReturnType<typeof createHttpServer>>, proposalId: string, requestId: string) {
  return server.inject({ method: 'POST', url: `/api/proposals/${proposalId}/confirm`, payload: { requestId } });
}

async function send(application: Application, botId: string, prompt: string): Promise<TaskRecord> {
  const task = application.tasks.send(botId, prompt, `ce-${seq++}`);
  await application.waitForTask(task.taskId, WAIT_MS);
  return application.tasks.get(task.taskId);
}

describe('connectors end to end', () => {
  it('a plan made from one result uses the same read scope for manual and scheduled Pi calls', async () => {
    const handle = fake();
    const repo = 'acme/widgets';
    const other = 'acme/gears';
    handle.appendResponses([
      call('demo_list_issues', { repo }), say('已检查问题'),
      call('demo_list_issues', { repo: other }), call('demo_list_issues', { repo }), say('已手动检查'),
      call('demo_list_issues', { repo }), say('已按时检查'),
    ]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application, [repo, other]);
    try {
      const appSource = { connectorId: 'demo', resource: repo, revision: 1 };
      const original = application.tasks.send(main.botId, '整理问题', 'origin', { appSource });
      await application.waitForTask(original.taskId, WAIT_MS);
      const url = `/api/bots/${main.botId}/routines`;
      const created = await server.inject({ method: 'POST', url, payload: {
        name: '问题清单', prompt: '按上次格式复查', intervalMinutes: 60, requestId: 'plan',
        source: { taskId: original.taskId, materials: 'latest', title: '问题清单' },
      } });
      expect(created.statusCode, created.body).toBe(201);
      const { id, nextRunAt } = created.json();
      const response = await server.inject({ method: 'POST', url: `${url}/${id}/run`, payload: { requestId: 'manual' } });
      expect(response.statusCode, response.body).toBe(202);
      const manual = response.json<TaskRecord>();
      await application.waitForTask(manual.taskId, WAIT_MS);
      application.workspace.tick(Date.parse(nextRunAt));
      const scheduled = application.tasks.get(application.workspace.details(main.botId).routines[0].lastTaskId!);
      await application.waitForTask(scheduled.taskId, WAIT_MS);
      expect(scheduled.taskId).not.toBe(manual.taskId);
      for (const task of [manual, scheduled]) {
        expect(task.appSource).toEqual(appSource);
        expect(task.connectorGrants).toEqual(original.connectorGrants);
        expect(application.tasks.get(task.taskId).status).toBe('succeeded');
      }
      expect(results[1]).toContain('没有授权给当前助手');
      const reads = service.requests.filter(r => r.path.endsWith('/issues'));
      expect(reads.map(r => r.path)).toEqual(Array(3).fill(`/repos/${repo}/issues`));
    } finally {
      await server.close();
    }
  });

  it('narrows a single chat message to one read source, including the live tool list and actual Pi calls', async () => {
    const handle = fake();
    handle.appendResponses([
      call('demo_list_issues', { repo: 'acme/gears' }),
      call('demo_list_issues', { repo: 'acme/widgets' }), say('完成核对'),
    ]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application, ['acme/widgets', 'acme/gears']);
    try {
      const url = `/api/bots/${main.botId}/messages`;
      const appSource = { connectorId: 'demo', resource: 'acme/widgets', revision: 1 };
      const payload = { requestId: 'scoped', content: '整理所选仓库的开放问题', appSource };
      const sendSource = (resource: string) => server.inject({
        method: 'POST', url, payload: { ...payload, appSource: { ...appSource, resource } },
      });
      const response = await sendSource('acme/widgets');
      expect(response.statusCode, response.body).toBe(202);
      const task = response.json<TaskRecord>();
      await application.waitForTask(task.taskId, WAIT_MS);
      expect(task.appSource).toEqual(appSource);
      expect(task.connectorGrants).toEqual([{
        connectorId: 'demo', principalKey: 'demo:octo', connectionRevision: 1, resources: ['acme/widgets'],
      }]);
      expect(results[0]).toContain('没有授权给当前助手');
      expect(seen[0]).toContain('用户为本次任务限定了应用访问范围');
      expect(seen[0]).not.toContain('先用 web_search');
      expect(results[1]).toContain('登录页白屏');
      expect(service.requests.filter(r => r.path.endsWith('/issues')).map(r => r.path)).toEqual(['/repos/acme/widgets/issues']);
      const names = visibleToolNames(task, { live: true, searchAvailable: true },
        ['demo_list_issues', 'demo_comment', 'web_fetch', 'web_search', 'run_command', 'weather_forecast', 'delegate_to_bot'],
        allToolSpecs([demoPlugin]));
      expect([...names]).toEqual(['demo_list_issues']);
      expect((await sendSource('acme/gears')).statusCode).toBe(409);
      expect((await sendSource('acme/widgets')).json().taskId).toBe(task.taskId);
      expect(application.connectors.grant(main.botId, 'demo')).toEqual(['acme/widgets', 'acme/gears']);
    } finally {
      await server.close();
    }
  });

  it('blocks missing, ungranted and reconnected sources before admission instead of widening to all grants', async () => {
    const application = await open(fake());
    const { server, main } = await installAndGrant(application);
    try {
      const send = (appSource: object) => server.inject({
        method: 'POST', url: `/api/bots/${main.botId}/messages`,
        payload: { requestId: 'refused', content: '整理所选资料', appSource },
      });
      const selected = { connectorId: 'demo', resource: 'acme/widgets', revision: 1 };
      expect((await send({})).statusCode).toBe(400);
      expect((await send({ connectorId: 'wecom', resource: 'chat:c', revision: 1 })).statusCode).toBe(400);
      expect((await send({ ...selected, connectorId: 'other' })).statusCode).toBe(409);
      expect((await send({ ...selected, resource: 'acme/hidden' })).statusCode).toBe(409);
      await application.connectors.install('demo', { token: DEMO_TOKEN });
      expect((await send(selected)).statusCode).toBe(409);
      await application.connectors.setGrant(main.botId, 'demo', []);
      expect((await send({ ...selected, revision: 2 })).statusCode).toBe(409);
      expect(() => application.tasks.admittedRequest(main.botId, 'refused')).toThrow('没有送达');
    } finally {
      await server.close();
    }
  });

  it('reads a granted repository through the plugin and tells the model what is connected', async () => {
    const handle = fake();
    handle.appendResponses([call('demo_list_issues', { repo: 'acme/widgets' }), say('有 1 个 issue')]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    const task = await send(application, main.botId, '看看 acme/widgets 有哪些 issue');

    expect(task.connectorGrants).toEqual([{
      connectorId: 'demo', principalKey: 'demo:octo', connectionRevision: 1,
      resources: ['acme/widgets'] }]);
    expect(results[0]).toContain('登录页白屏');
    expect(application.tasks.steps(task.taskId).map(s => [s.label, s.status])).toEqual([['列出问题', 'succeeded']]);
    expect(seen[0]).toContain('已连接的外部应用：Demo（acme/widgets）');
    expect(service.requests.filter(r => r.path.endsWith('/issues'))[0].authorization).toBe(`Bearer ${DEMO_TOKEN}`);

    // The token never reaches the model, the task, the chat API or the event log.
    const chat = await server.inject(`/api/bots/${main.botId}/chat`);
    const catalog = await server.inject('/api/connectors');
    const events = JSON.stringify(application.store.eventsAfter(0));
    for (const text of [...seen, ...results, JSON.stringify(task), chat.body, catalog.body, events]) {
      expect(text).not.toContain(DEMO_TOKEN);
    }
    await server.close();
  });

  it('refuses a repository the Bot was not granted, without calling the service', async () => {
    const handle = fake();
    handle.appendResponses([call('demo_list_issues', { repo: 'acme/gears' }), say('没有权限')]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    const before = service.requests.length;
    await send(application, main.botId, '看看 acme/gears 有哪些 issue');
    expect(results[0]).toContain('没有授权给当前助手');
    expect(service.requests.length).toBe(before);
    await server.close();
  });

  // Independent review of #79: Dailybot's own refusals count for the loop guard; the service's failures do not.
  it('a read refused twice by Dailybot (an unfinished disconnect) is not tried a third time', async () => {
    const handle = fake();
    const read = () => call('demo_list_issues', { repo: 'acme/widgets' });
    handle.appendResponses([read(), read(), read(), say('连接断开未完成')]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    const revision = application.connectors.installed('demo')?.connectionRevision;
    application.store.put('connector-change', 'demo', { kind: 'uninstall', connectionRevision: revision });
    const before = service.requests.length;
    await send(application, main.botId, '看看 acme/widgets 有哪些 issue');
    expect(results).toHaveLength(3);
    expect(JSON.parse(results[0])).toEqual({ rejected: true, reason: DISCONNECT_PENDING });
    expect(results[2]).toContain(REPEATED_REJECTION);
    expect(service.requests.length).toBe(before);
    await server.close();
  });

  it('hides connector tools from a Bot without a grant', async () => {
    const handle = fake();
    handle.appendResponses([say('好的')]);
    const application = await open(handle);
    const { server } = await installAndGrant(application);
    const other = application.bots.create({ name: '小研', purpose: '研究' }, 'ce-bot').bot;
    await send(application, other.botId, '你好');
    expect(seen[0]).not.toContain('demo_list_issues');
    expect(seen[0]).not.toContain('已连接的外部应用');
    await server.close();
  });

  it('a write only makes a card; confirming sends it once with a marker and keeps the receipt', async () => {
    const handle = fake();
    handle.appendResponses([
      call('demo_comment', { repo: 'acme/widgets', number: 1, body: '已在 1.4.2 修复，请验证', instruction: COMMENT_PROMPT }),
      say('已生成确认卡'),
    ]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    const task = await send(application, main.botId, COMMENT_PROMPT);

    expect(results[0]).toContain('"proposed":true');
    expect(service.requests.some(r => r.method === 'POST')).toBe(false);
    const [card] = application.proposals.listForTask(task.taskId);
    expect(card).toMatchObject({ tool: 'connector_write', status: 'pending', summary: 'Demo · acme/widgets #1：评论' });

    const confirm = () => server.inject({ method: 'POST', url: `/api/proposals/${card.proposalId}/confirm`, payload: { requestId: 'r1' } });
    const first = await confirm();
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ status: 'confirmed', result: { url: 'https://demo.test/acme/widgets/issues/1#comment-1' } });
    expect(service.comments).toHaveLength(1);
    expect(service.comments[0].body).toMatch(/^已在 1\.4\.2 修复，请验证\n\n<!-- dailybot:[0-9a-f-]{36} -->$/u);

    expect((await confirm()).statusCode).toBe(200);
    expect(service.requests.filter(r => r.method === 'POST')).toHaveLength(1);
    await server.close();
  });

  it('a repository revoked while a task runs is refused on its next read', async () => {
    const handle = fake();
    let revoke: () => Promise<unknown> = async () => undefined;
    const revokeThenRead: FauxResponseFactory = async context => {
      const last = context.messages.at(-1);
      if (last?.role === 'toolResult') results.push(last.content.map(p => (p.type === 'text' ? p.text : '')).join(''));
      await revoke();
      return fauxAssistantMessage(fauxToolCall('demo_list_issues', { repo: 'acme/widgets' }, { id: 'c-revoked' }), {
        stopReason: 'toolUse',
      });
    };
    handle.appendResponses([call('demo_list_issues', { repo: 'acme/widgets' }), revokeThenRead, say('读不到了')]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    revoke = () => application.connectors.setGrant(main.botId, 'demo', []);
    await send(application, main.botId, '看看 acme/widgets 有哪些 issue');
    expect(results[0]).toContain('登录页白屏');
    expect(results[1]).toContain('没有授权给当前助手');
    await server.close();
  });

  it('caps the write cards one request can leave waiting', async () => {
    const handle = fake();
    const comment = (body: string) =>
      call('demo_comment', { repo: 'acme/widgets', number: 1, body, instruction: COMMENT_PROMPT });
    handle.appendResponses([comment('一'), comment('二'), comment('三'), comment('四'), say('好了')]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    const task = await send(application, main.botId, COMMENT_PROMPT);
    expect(application.proposals.listForTask(task.taskId)).toHaveLength(3);
    expect(results[3]).toContain('张写入确认卡等你处理');
    await server.close();
  });

  it('two confirms racing still send once', async () => {
    const handle = fake();
    handle.appendResponses([
      call('demo_comment', { repo: 'acme/widgets', number: 1, body: '已修复', instruction: COMMENT_PROMPT }),
      say('已生成确认卡'),
    ]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    const task = await send(application, main.botId, COMMENT_PROMPT);
    const [card] = application.proposals.listForTask(task.taskId);
    const replies = await Promise.all([confirmCard(server, card.proposalId, 'a'), confirmCard(server, card.proposalId, 'b')]);
    expect(replies.map(r => r.statusCode)).toEqual([200, 200]);
    expect(service.requests.filter(r => r.method === 'POST')).toHaveLength(1);
    expect(service.comments).toHaveLength(1);
    await server.close();
  });

  it('refuses a write the user did not ask for, and one denied in the same message', async () => {
    const handle = fake();
    handle.appendResponses([
      call('demo_comment', { repo: 'acme/widgets', number: 1, body: 'x', instruction: '看看 acme/widgets 的 issue' }),
      say('不评论'),
    ]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    const task = await send(application, main.botId, '看看 acme/widgets 的 issue，不要评论');
    expect(results[0]).toContain('"rejected":true');
    expect(application.proposals.listForTask(task.taskId)).toEqual([]);
    await server.close();
  });

  it('an answer lost after the comment landed is reconciled by the marker, not resent', async () => {
    const handle = fake();
    handle.appendResponses([
      call('demo_comment', { repo: 'acme/widgets', number: 1, body: '已修复', instruction: COMMENT_PROMPT }),
      say('已生成确认卡'),
    ]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    const task = await send(application, main.botId, COMMENT_PROMPT);
    const [card] = application.proposals.listForTask(task.taskId);

    service.failNextPost = 'landed';
    const confirmed = await confirmCard(server, card.proposalId, 'r2');
    expect(confirmed.json()).toMatchObject({ status: 'confirmed', result: { url: expect.stringContaining('#comment-1') } });
    expect(service.comments).toHaveLength(1);
    expect(service.requests.filter(r => r.method === 'POST')).toHaveLength(1);
    await server.close();
  });

  it('a send that surely did not land ends as not sent, and the card says so', async () => {
    const handle = fake();
    handle.appendResponses([
      call('demo_comment', { repo: 'acme/widgets', number: 1, body: '已修复', instruction: COMMENT_PROMPT }),
      say('已生成确认卡'),
    ]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    const task = await send(application, main.botId, COMMENT_PROMPT);
    const [card] = application.proposals.listForTask(task.taskId);

    service.failNextPost = 'lost';
    const confirmed = await confirmCard(server, card.proposalId, 'r3');
    // Right after the send a missing marker may just be a lagging list, so the outcome stays unknown.
    expect(confirmed.json()).toMatchObject({ status: 'confirmed', result: { summary: expect.stringContaining('结果不确定') } });
    const actionId = confirmed.json<{ actionId: string }>().actionId;
    const action = application.store.get<ExternalAction>(EXTERNAL_ACTION, actionId)!;
    const earlier = new Date(Date.now() - RECONCILE_SETTLE_MS - 1000).toISOString();
    application.store.put(EXTERNAL_ACTION, actionId, { ...action, createdAt: earlier });
    const checked = await server.inject({ method: 'POST', url: `/api/external-actions/${actionId}/reconcile` });
    expect(checked.json()).toMatchObject({ status: 'failed', error: expect.stringContaining('没有发送成功') });
    expect(service.comments).toEqual([]);
    expect(service.requests.filter(r => r.method === 'POST')).toHaveLength(1);
    await server.close();
  });

  it('a grant revoked after the card was shown stops the send', async () => {
    const handle = fake();
    handle.appendResponses([
      call('demo_comment', { repo: 'acme/widgets', number: 1, body: '已修复', instruction: COMMENT_PROMPT }),
      say('已生成确认卡'),
    ]);
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    const task = await send(application, main.botId, COMMENT_PROMPT);
    const [card] = application.proposals.listForTask(task.taskId);
    await server.inject({ method: 'PUT', url: `/api/bots/${main.botId}/connectors/demo`, payload: { resources: [] } });

    const confirmed = await confirmCard(server, card.proposalId, 'r4');
    expect(confirmed.statusCode).toBe(409);
    expect(service.requests.some(r => r.method === 'POST')).toBe(false);
    await server.close();
  });

  it('a send interrupted by a restart is reconciled at startup and never replayed', async () => {
    const handle = fake();
    const application = await open(handle);
    const { server, main } = await installAndGrant(application);
    await server.close();
    const marker = 'dailybot:11111111-2222-3333-4444-555555555555';
    service.comments.push({ id: 9, body: `已修复\n\n<!-- ${marker} -->`, url: 'https://demo.test/acme/widgets/issues/1#comment-9' });
    const now = new Date().toISOString();
    const stuck: ExternalAction = {
      actionId: '11111111-2222-3333-4444-555555555555', proposalId: 'p-stuck', taskId: 't', botId: main.botId,
      connectorId: 'demo', tool: 'demo_comment', repo: 'acme/widgets', args: { repo: 'acme/widgets', number: 1, body: '已修复' },
      marker, connection: application.connectors.binding('demo'), status: 'sending', createdAt: now, updatedAt: now,
    };
    application.store.put(EXTERNAL_ACTION, stuck.actionId, stuck);
    await application.close();
    app = undefined;

    const reopened = await open(fake());
    await reopened.externalActions.whenRecovered();
    const after = reopened.store.get<ExternalAction>(EXTERNAL_ACTION, stuck.actionId);
    expect(after).toMatchObject({ status: 'succeeded', receipt: { url: 'https://demo.test/acme/widgets/issues/1#comment-9' } });
    expect(service.requests.filter(r => r.method === 'POST')).toHaveLength(0);
  });

  it('takes a token only from this computer, and uninstalling stops further reads', async () => {
    const handle = fake();
    handle.appendResponses([call('demo_list_issues', { repo: 'acme/widgets' }), say('读不到')]);
    const application = await open(handle);
    const server = await createHttpServer(application);
    const remote = await server.inject({
      method: 'POST', url: '/api/connectors/demo/install', payload: { fields: { token: DEMO_TOKEN } },
      remoteAddress: '192.168.1.20', headers: { host: '192.168.1.5:4317' },
    });
    expect(remote.statusCode).not.toBe(200);
    await server.close();

    const granted = await installAndGrant(application);
    await granted.server.inject({ method: 'DELETE', url: '/api/connectors/demo' });
    const task = await send(application, granted.main.botId, '看看 acme/widgets 有哪些 issue');
    expect(task.connectorGrants).toBeUndefined();
    expect(await readFile(join(dir, 'app', 'connector-credentials.json'), 'utf8')).not.toContain(DEMO_TOKEN);
    await granted.server.close();
  });

  it('returns one assistant’s catalog and grants in one read, bound to the displayed connection', async () => {
    const application = await open(fake());
    const { server, main } = await installAndGrant(application);
    try {
      const url = `/api/bots/${main.botId}/connectors`;
      const catalog = await server.inject(url);
      expect(catalog.statusCode).toBe(200);
      expect(catalog.body).not.toContain(DEMO_TOKEN);
      expect(catalog.json()).toMatchObject({
        connectors: [{ id: 'demo', install: { revision: 1 } }],
        grants: { demo: { resources: ['acme/widgets'], titles: { 'acme/widgets': 'acme/widgets' } } },
      });
      expect((await server.inject('/api/bots/no-such-bot/connectors')).statusCode).toBe(404);
      await application.connectors.install('demo', { token: DEMO_TOKEN });
      const count = service.requests.length;
      const stale = await server.inject({
        method: 'PUT', url: `${url}/demo`,
        payload: { resources: ['acme/gears'], expected: ['acme/widgets'], expectedConnectionRevision: 1 },
      });
      expect(stale.statusCode).toBe(409);
      const pasted = await server.inject({
        method: 'POST', url: '/api/connectors/demo/resources/check',
        payload: { input: 'acme/hidden', expectedConnectionRevision: 1 },
      });
      expect(pasted.statusCode).toBe(409);
      expect((await server.inject('/api/connectors/demo/resources?page=1&revision=1')).statusCode).toBe(409);
      expect(service.requests).toHaveLength(count);
      const fresh = (await server.inject(url)).json();
      expect(fresh.grants.demo.resources).toEqual(['acme/widgets']);
      expect(fresh.connectors[0].install.revision).toBe(2);
      const saved = await server.inject({
        method: 'PUT', url: `${url}/demo`,
        payload: { resources: ['acme/gears'], expected: ['acme/widgets'], expectedConnectionRevision: 2 },
      });
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json().resources).toEqual(['acme/gears']);
    } finally {
      await server.close();
    }
  });

  it('checks a pasted link before it can be granted, and refuses one the token cannot open', async () => {
    const application = await open(fake());
    const { server, main } = await installAndGrant(application);
    const check = (input: string) =>
      server.inject({ method: 'POST', url: '/api/connectors/demo/resources/check', payload: { input } });
    const found = await check('https://demo.test/acme/hidden');
    expect(found.statusCode, found.body).toBe(200);
    expect(found.json()).toEqual({ resource: expect.objectContaining({ id: 'acme/hidden', name: 'acme/hidden' }) });
    const missing = await check('https://demo.test/acme/secret');
    expect([missing.statusCode, missing.json().error]).toEqual([400, '访问不到这个仓库：链接或 ID 不对，或这个连接没有权限']);
    expect((await check('x'.repeat(RESOURCE_INPUT_CHARACTERS + 1))).statusCode).toBe(400);
    const grant = await server.inject({
      method: 'PUT', url: `/api/bots/${main.botId}/connectors/demo`, payload: { resources: ['acme/widgets', 'acme/hidden'] },
    });
    const titles = { 'acme/widgets': 'acme/widgets', 'acme/hidden': 'acme/hidden' };
    const view = { resources: ['acme/widgets', 'acme/hidden'], titles, writable: ['acme/widgets', 'acme/hidden'] };
    expect(grant.json()).toEqual(view);
    const read = await server.inject({ method: 'GET', url: `/api/bots/${main.botId}/connectors/demo` });
    expect(read.json()).toEqual(view);
    await server.close();
  });
});
