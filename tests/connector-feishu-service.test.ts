import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication } from '../src/app/bootstrap.js';
import { ExternalActionService } from '../src/connectors/framework/actions.js';
import { asRecord } from '../src/connectors/framework/contract.js';
import type { ConnectorFetch } from '../src/connectors/framework/http.js';
import { ConnectorService } from '../src/connectors/framework/service.js';
import { feishuPlugin } from '../src/connectors/plugins/feishu/index.js';
import { FileCredentials } from '../src/models/credentials.js';
import { ProductStore } from '../src/storage/product-store.js';

const APP_ID = 'cli_test';
const APP_SECRET = 'feishu-secret-xyz';
const DOC_ID = 'doxcnAJ9VRRJqVMYZ1MyKnavXWe';
const CREDENTIALS = { app_id: APP_ID, app_secret: APP_SECRET };
const CHAT = 'chat:oc_1';
const PAGE = `page:${DOC_ID}`;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const ok = (data: unknown) => json({ code: 0, msg: 'success', data });

/** Both fake deployments intentionally return the same account and resource ids, but accept disjoint tokens. */
class FakeFeishu {
  exchanges = 0;
  revokeNext = false;
  disabled = false;
  sent: Record<string, unknown>[] = [];
  /** What GET /im/v1/messages lists; undefined lists one plain message. */
  messages: Record<string, unknown>[] | undefined;
  hosts = new Set<string>();
  requests: string[] = [];
  fetch: ConnectorFetch = async (input, init) => {
    const url = new URL(input);
    this.hosts.add(url.host);
    const path = url.pathname.replace(/^\/open-apis/u, '');
    this.requests.push(path);
    if (url.protocol !== 'https:' || path === url.pathname || init?.redirect !== 'manual') return json({}, 400);
    const auth = new Headers(init?.headers).get('authorization');
    if (path === '/auth/v3/tenant_access_token/internal') {
      const body = asRecord(JSON.parse(String(init?.body)));
      if (auth || init?.method !== 'POST' || Object.keys(body).length !== 2) return json({}, 400);
      if (body.app_id !== APP_ID || body.app_secret !== APP_SECRET) return json({ code: 10014, msg: 'app secret invalid' });
      this.exchanges++;
      return json({ code: 0, msg: 'ok', tenant_access_token: `${url.host}-${this.exchanges}`, expire: 7200 });
    }
    if (auth !== `Bearer ${url.host}-${this.exchanges}` || this.revokeNext) {
      this.revokeNext = false;
      // Feishu answers a dead token with HTTP 400 and the code in the body.
      return json({ code: 99991663, msg: 'Invalid access token' }, 400);
    }
    if (path === '/bot/v3/info') {
      return json({ code: 0, msg: 'ok', bot: { app_name: '周报助手', open_id: 'ou_bot', activate_status: this.disabled ? 1 : 2 } });
    }
    if (path === '/im/v1/chats') return ok({ items: [{ chat_id: 'oc_1', name: '周会群' }], has_more: false });
    if (path === '/im/v1/chats/oc_1') return ok({ chat_id: 'oc_1', name: '周会群' });
    if (path === '/drive/v1/files') {
      const link = `https://team.${url.host.slice(5)}/docx/${DOC_ID}?from=copy`;
      return ok({ files: [{ token: DOC_ID, name: '周报', type: 'docx', url: link }] });
    }
    if (path === `/docx/v1/documents/${DOC_ID}`) return ok({ document: { document_id: DOC_ID, title: '周报' } });
    if (path === `/docx/v1/documents/${DOC_ID}/raw_content`) return ok({ content: '本周计划' });
    if (path === '/im/v1/messages' && init?.method === 'POST') {
      this.sent.push(asRecord(JSON.parse(String(init.body))));
      return ok({ message_id: 'om_sent', chat_id: 'oc_1' });
    }
    if (path === '/im/v1/messages' && this.messages) return ok({ items: this.messages, has_more: false });
    if (path === '/im/v1/messages') {
      const content = JSON.stringify({ text: '早' });
      const item = { message_id: 'om_1', msg_type: 'text', create_time: '1761097000000', body: { content }, sender: {} };
      return ok({ items: [item], has_more: false });
    }
    return json({ code: 1254000, msg: 'not found' }, 404);
  };
}

let dir: string;
let store: ProductStore;
let secrets: FileCredentials;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-feishu-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  secrets = new FileCredentials(join(dir, 'connector-credentials.json'), '连接器凭据无法读取');
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function pendingSend(connectors: ConnectorService) {
  const now = new Date().toISOString();
  const args = { connectorId: 'feishu', tool: 'feishu_send_message', repo: CHAT, args: { chat: CHAT, text: '收到' } };
  store.put('action-proposal', 'send', {
    proposalId: 'send', runId: 'run', taskId: 'task', botId: 'bot', tool: 'connector_write',
    args: { ...args, connection: connectors.binding('feishu') },
    instruction: '发送收到', summary: '收到', status: 'pending', createdAt: now, updatedAt: now,
  });
  return new ExternalActionService(store, connectors);
}

describe('feishu connector through the connector service', () => {
  it.each([
    ['feishu.cn', '飞书', '发送飞书群消息'],
    ['larksuite.com', 'Lark', '发送 Lark 群消息'],
  ])('names %s on reads and the confirmation card and sends only the confirmed content', async (domain, name, title) => {
    const remote = new FakeFeishu();
    const cost = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
    const handle = fauxProvider({ provider: 'fake-domain', models: [{ id: 'm1', reasoning: false, contextWindow: 128_000, cost }] });
    const instruction = '先读周会群最近的消息，再在周会群发消息：收到';
    let readResult = '';
    handle.appendResponses([
      fauxAssistantMessage(fauxToolCall('feishu_read_messages', { chat: CHAT }), { stopReason: 'toolUse' }),
      context => {
        const last = context.messages.at(-1);
        if (last?.role === 'toolResult') readResult = last.content.map(part => part.type === 'text' ? part.text : '').join('');
        const send = fauxToolCall('feishu_send_message', { chat: CHAT, text: '收到', instruction });
        return fauxAssistantMessage(send, { stopReason: 'toolUse' });
      },
      fauxAssistantMessage(fauxText('请确认')),
    ]);
    const app = await openApplication({
      dataDir: join(dir, 'host'), delayMs: 1, testProviders: [handle.provider],
      connectorPlugins: [feishuPlugin], connectorFetch: remote.fetch,
    });
    const server = await createHttpServer(app);
    try {
      const main = app.bots.list().find(bot => bot.isMain);
      if (!main) throw new Error('missing main assistant');
      const install = await server.inject({
        method: 'POST', url: '/api/connectors/feishu/install', payload: { fields: { ...CREDENTIALS, domain } },
      });
      expect(install.statusCode).toBe(200);
      const grant = await server.inject({
        method: 'PUT', url: `/api/bots/${main.botId}/connectors/feishu`, payload: { resources: [CHAT] },
      });
      expect(grant.statusCode).toBe(200);
      const task = app.tasks.send(main.botId, instruction, 'send');
      await app.waitForTask(task.taskId, 10_000);
      expect(JSON.parse(readResult)).toMatchObject({ connector: name, repo: CHAT, items: [{ text: '早' }] });
      const [card] = app.proposals.listForTask(task.taskId);
      expect(card).toMatchObject({ status: 'pending', summary: `${name} · ${CHAT}：${title}`, args: { preview: { title } } });
      const visible = JSON.stringify([readResult, card.summary, card.args.preview]);
      for (const hidden of [APP_SECRET, APP_ID, 'ou_bot']) expect(visible).not.toContain(hidden);
      expect(remote.sent).toEqual([]);
      const confirm = () => server.inject({
        method: 'POST', url: `/api/proposals/${card.proposalId}/confirm`, payload: { requestId: 'r1', editedText: '收到，谢谢' },
      });
      const reply = await confirm();
      const url = `https://applink.${domain}/client/chat/open?openChatId=oc_1`;
      expect(reply.json()).toMatchObject({ status: 'confirmed', result: { url } });
      expect((await confirm()).statusCode).toBe(200);
      expect(remote.sent).toEqual([expect.objectContaining({ content: '{"text":"收到，谢谢"}' })]);
      expect([...remote.hosts]).toEqual([`open.${domain}`]);
    } finally {
      await server.close();
      await app.close();
    }
  });

  it.each(['feishu.cn', 'larksuite.com'])('keeps read requests, token refresh and resource links on %s', async domain => {
    const remote = new FakeFeishu();
    const open = () => new ConnectorService(store, secrets, [feishuPlugin], remote.fetch);
    const initial = open();
    await initial.install('feishu', { ...CREDENTIALS, domain, apiBase: 'https://ignored.example' });
    await initial.close();
    const connectors = open();
    const [entry] = connectors.catalog();
    expect(entry.fields[0].defaultValue).toBe(domain);
    expect(entry.tokenUrl).toBe(`https://open.${domain}/app`);
    expect(JSON.stringify(entry)).not.toContain(APP_ID);
    expect(JSON.stringify(entry)).not.toContain(APP_SECRET);
    expect(connectors.installed('feishu')?.settings).toEqual({ app_id: APP_ID, domain });

    const url = `https://team.${domain}/docx/${DOC_ID}`;
    const listed = await connectors.resources('feishu', 1);
    expect(listed.items[0]).toMatchObject({ id: PAGE, url });
    expect(await connectors.checkResource('feishu', `${url}?from=copy`)).toMatchObject({ id: PAGE, url });
    const otherDomain = domain === 'feishu.cn' ? 'larksuite.com' : 'feishu.cn';
    remote.requests.length = 0;
    await expect(connectors.checkResource('feishu', url.replace(domain, otherDomain))).rejects.toThrow(domain);
    expect(remote.requests).toEqual([]);
    await connectors.setGrant('bot', 'feishu', [CHAT]);
    await connectors.setGrant('bot', 'feishu', [CHAT, PAGE]);
    expect(remote.requests).toEqual(['/im/v1/chats/oc_1', `/docx/v1/documents/${DOC_ID}`]);
    expect(remote.exchanges).toBe(2);
    const authorization = { botId: 'bot', ...connectors.binding('feishu') };
    const read = () => connectors.read('feishu', 'feishu_read_doc', { page: PAGE }, PAGE, undefined, authorization);
    remote.revokeNext = true;
    expect((await read()).items).toEqual([expect.objectContaining({ page: PAGE, text: '本周计划' })]);
    expect(remote.exchanges).toBe(3);

    await connectors.setGrant('bot', 'feishu', []);
    await expect(read()).rejects.toMatchObject({ kind: 'forbidden' });
    expect(remote.exchanges).toBe(3);
    expect([...remote.hosts]).toEqual([`open.${domain}`]);
  });

  it('rejects malformed and unknown deployments before exchanging credentials or reading resources', async () => {
    const remote = new FakeFeishu();
    const connectors = new ConnectorService(store, secrets, [feishuPlugin], remote.fetch);
    for (const domain of ['', null, 1, 'larksuite.com.example', 'https://open.larksuite.com', '__proto__']) {
      await expect(connectors.install('feishu', { ...CREDENTIALS, domain })).rejects.toThrow('服务域');
    }
    expect(remote.requests).toEqual([]);
    await connectors.install('feishu', CREDENTIALS);
    const saved = connectors.installed('feishu');
    store.put('connector-install', 'feishu', { ...saved, settings: { ...saved?.settings, domain: 'unsupported.example' } });
    remote.requests.length = 0;
    await expect(connectors.resources('feishu', 1)).rejects.toThrow('服务域');
    expect(remote.requests).toEqual([]);
  });

  it('restores pre-domain connections in China, preserving grants only while the same identity is retained', async () => {
    const remote = new FakeFeishu();
    const connectors = new ConnectorService(store, secrets, [feishuPlugin], remote.fetch);
    await connectors.install('feishu', CREDENTIALS);
    await connectors.setGrant('bot', 'feishu', [CHAT]);
    const saved = asRecord(store.get('connector-install', 'feishu'));
    const { principalKey: _principal, connectionRevision: _revision, ...legacy } = saved;
    const restore = () => store.put('connector-install', 'feishu', { ...legacy, settings: { app_id: APP_ID } });
    restore();
    const restart = new ConnectorService(store, secrets, [feishuPlugin], remote.fetch);
    expect(restart.catalog()[0].fields[0].defaultValue).toBe('feishu.cn');
    expect((await restart.resources('feishu', 1)).items[0].url).toContain('.feishu.cn/');
    await restart.install('feishu', { ...CREDENTIALS, domain: 'feishu.cn' });
    expect(restart.grant('bot', 'feishu')).toEqual([CHAT]);
    expect([...remote.hosts]).toEqual(['open.feishu.cn']);
    restore();
    await restart.install('feishu', { ...CREDENTIALS, domain: 'larksuite.com' });
    expect(restart.grant('bot', 'feishu')).toEqual([]);
  });

  it('never uses a newly persisted secret with an older domain while recovery is pending', async () => {
    const remote = new FakeFeishu();
    const open = () => new ConnectorService(store, secrets, [feishuPlugin], remote.fetch);
    const connectors = open();
    await connectors.install('feishu', CREDENTIALS);
    const original = connectors.installed('feishu');
    await connectors.install('feishu', { ...CREDENTIALS, domain: 'larksuite.com' });
    // A host stopped after writing the secret but before committing the replacement in the database.
    const install = connectors.installed('feishu');
    store.put('connector-change', 'feishu', { kind: 'install', install, changedIdentity: true, replaces: true });
    store.put('connector-install', 'feishu', original);
    remote.hosts.clear();
    const restart = open();
    await expect(restart.resources('feishu', 1)).rejects.toThrow('连接已变化');
    expect([...remote.hosts]).toEqual([]);
    await restart.recover();
    await restart.resources('feishu', 1);
    expect([...remote.hosts]).toEqual(['open.larksuite.com']);
  });

  it('switches deployments only after verification, even when bot ids coincide, and never reuses the old card', async () => {
    const remote = new FakeFeishu();
    const connectors = new ConnectorService(store, secrets, [feishuPlugin], remote.fetch);
    await connectors.install('feishu', { ...CREDENTIALS, domain: 'larksuite.com' });
    await connectors.setGrant('bot', 'feishu', [CHAT]);
    const actions = pendingSend(connectors);
    const old = connectors.binding('feishu');
    const replacement = { ...CREDENTIALS, domain: 'feishu.cn' };
    remote.disabled = true;
    remote.hosts.clear();
    await expect(connectors.install('feishu', CREDENTIALS)).rejects.toThrow('服务域');
    expect([...remote.hosts]).toEqual([]);
    await expect(connectors.install('feishu', replacement)).rejects.toThrow('启用');
    expect([...remote.hosts]).toEqual(['open.feishu.cn']);
    expect(connectors.binding('feishu')).toEqual(old);
    expect(connectors.grant('bot', 'feishu')).toEqual([CHAT]);
    expect(store.get('action-proposal', 'send')).toMatchObject({ status: 'pending' });
    remote.hosts.clear();
    remote.disabled = false;
    const connection = await connectors.connection('feishu');
    await connection.listResources(1);
    expect([...remote.hosts]).toEqual(['open.larksuite.com']);
    remote.hosts.clear();
    await connectors.install('feishu', replacement);
    expect(connectors.binding('feishu').principalKey).not.toBe(old.principalKey);
    expect(connectors.grant('bot', 'feishu')).toEqual([]);
    await expect(connection.listResources(1)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(connectors.boundConnection('feishu', old, true)).rejects.toMatchObject({ kind: 'needs_reauth' });
    await connectors.setGrant('bot', 'feishu', [CHAT]);
    await expect(actions.confirm('send', 'request')).rejects.toMatchObject({ statusCode: 409 });
    expect(remote.sent).toEqual([]);
    expect([...remote.hosts]).toEqual(['open.feishu.cn']);
  });

  it.each(['feishu.cn', 'larksuite.com'])('reconciles only its own app messages on %s', async domain => {
    const feishu = new FakeFeishu();
    const connectors = new ConnectorService(store, secrets, [feishuPlugin], feishu.fetch);
    await connectors.install('feishu', { ...CREDENTIALS, domain });
    const since = '2026-10-22T12:00:00.000Z';
    const sent = (id: string, appId: string) => ({
      message_id: id,
      msg_type: 'text',
      create_time: String(Date.parse(since) + 1000),
      body: { content: JSON.stringify({ text: '周会改到周三' }) },
      sender: { id: appId, id_type: 'app_id', sender_type: 'app' },
    });
    const binding = connectors.binding('feishu');
    const reconcile = async () => (await connectors.boundConnection('feishu', binding, true))
      .reconcile('feishu_send_message', { chat: 'chat:oc_1', text: '周会改到周三' }, 'chat:oc_1', 'm1', since);
    // Another bot in the group posted the same text first; it is not taken for ours.
    feishu.messages = [sent('om_other_bot', 'cli_other'), sent('om_ours', APP_ID)];
    expect(await reconcile()).toEqual({ id: 'om_ours', url: `https://applink.${domain}/client/chat/open?openChatId=oc_1` });
    feishu.messages = [sent('om_other_bot', 'cli_other')];
    expect(await reconcile()).toBe('absent');
    expect([...feishu.hosts]).toEqual([`open.${domain}`]);
  });

  it('installs with app id and secret, keeps the secret only in the credential file and stays on open.feishu.cn', async () => {
    const feishu = new FakeFeishu();
    const connectors = new ConnectorService(store, secrets, [feishuPlugin], feishu.fetch);
    expect(await connectors.install('feishu', { app_id: APP_ID, app_secret: APP_SECRET })).toMatchObject({
      login: 'ou_bot',
      name: '周报助手',
    });
    expect(store.get('connector-install', 'feishu')).toMatchObject({ settings: { app_id: APP_ID }, status: 'connected' });
    expect(JSON.stringify(store.list('connector-install'))).not.toContain(APP_SECRET);
    expect(JSON.stringify(connectors.catalog())).not.toContain(APP_SECRET);
    expect(await readFile(join(dir, 'connector-credentials.json'), 'utf8')).toContain(APP_SECRET);
    expect([...feishu.hosts]).toEqual(['open.feishu.cn']);
  });

  it('a wrong secret saves nothing and says so without the secret', async () => {
    const connectors = new ConnectorService(store, secrets, [feishuPlugin], new FakeFeishu().fetch);
    const install = connectors.install('feishu', { app_id: APP_ID, app_secret: 'wrong-secret' });
    await expect(install).rejects.toThrow('App ID 或 App Secret 不正确');
    await expect(install).rejects.not.toThrow('wrong-secret');
    expect(connectors.installed('feishu')).toBeUndefined();
  });

  it('grants a chat and a document by prefixed id, refuses unprefixed or unseen ids, and reads a granted chat', async () => {
    const feishu = new FakeFeishu();
    const connectors = new ConnectorService(store, secrets, [feishuPlugin], feishu.fetch);
    await connectors.install('feishu', { app_id: APP_ID, app_secret: APP_SECRET });
    expect(await connectors.setGrant('bot-1', 'feishu', ['chat:oc_1', `page:${DOC_ID}`])).toEqual(['chat:oc_1', `page:${DOC_ID}`]);
    await expect(connectors.setGrant('bot-1', 'feishu', ['oc_1'])).rejects.toThrow('chat:、page:');
    await expect(connectors.setGrant('bot-1', 'feishu', ['chat:oc_2'])).rejects.toThrow('令牌访问不到');
    const result = await connectors.read('feishu', 'feishu_read_messages', { chat: 'chat:oc_1' }, 'chat:oc_1');
    expect(result.items).toEqual([expect.objectContaining({ id: 'om_1', text: '早' })]);
  });

  it('a read refused as an invalid token (HTTP 400, code 99991663) exchanges a fresh token once and retries', async () => {
    const feishu = new FakeFeishu();
    const connectors = new ConnectorService(store, secrets, [feishuPlugin], feishu.fetch);
    await connectors.install('feishu', { app_id: APP_ID, app_secret: APP_SECRET });
    feishu.revokeNext = true;
    const result = await connectors.read('feishu', 'feishu_read_messages', { chat: 'chat:oc_1' }, 'chat:oc_1');
    expect(result.items).toHaveLength(1);
    expect(feishu.exchanges).toBe(2);
  });

  it('sends through the saved connection with the exchanged token and the marker as uuid', async () => {
    const feishu = new FakeFeishu();
    const connectors = new ConnectorService(store, secrets, [feishuPlugin], feishu.fetch);
    await connectors.install('feishu', { app_id: APP_ID, app_secret: APP_SECRET });
    const connection = await connectors.connection('feishu');
    const receipt = await connection.send('feishu_send_message', { chat: 'chat:oc_1', text: '收到' }, 'chat:oc_1', 'dailybot:a1');
    expect(receipt.id).toBe('om_sent');
    expect(feishu.sent).toEqual([{ receive_id: 'oc_1', msg_type: 'text', content: '{"text":"收到"}', uuid: 'dailybot:a1' }]);
  });
});
