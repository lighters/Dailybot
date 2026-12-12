import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication } from '../src/app/bootstrap.js';
import { ExternalActionService } from '../src/connectors/framework/actions.js';
import { asRecord } from '../src/connectors/framework/contract.js';
import { APP_ID, APP_SECRET, DOC_ID, FakeFeishu, WIKI_ALIAS_NODE_ID, WIKI_DOC_ID, WIKI_NODE_ID } from './fixtures/fake-feishu.js';
import { ConnectorService } from '../src/connectors/framework/service.js';
import { feishuPlugin } from '../src/connectors/plugins/feishu/index.js';
import { workLink } from '../src/contracts/work-link.js';
import { FileCredentials } from '../src/models/credentials.js';
import { ProductStore } from '../src/storage/product-store.js';

const CREDENTIALS = { app_id: APP_ID, app_secret: APP_SECRET };
const CHAT = 'chat:oc_1';
const PAGE = `page:${DOC_ID}`;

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
      const receipt = workLink(reply.json().result.url);
      expect(receipt).toEqual({ connectorId: 'feishu', kind: 'chat', domain, resource: CHAT, url });
      const checked = await server.inject({
        method: 'POST', url: '/api/connectors/feishu/resources/check', payload: { input: receipt?.url },
      });
      expect(checked.json()).toMatchObject({ resource: { id: CHAT, name: '群 · 周会群', url } });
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
    const chatLink = `https://applink.${domain}/client/chat/open?openChatId=oc_1`;
    await expect(connectors.checkResource('feishu', chatLink.replace(domain, otherDomain))).rejects.toThrow(domain);
    expect(remote.requests).toEqual([]);
    expect(await connectors.checkResource('feishu', chatLink)).toMatchObject({ id: CHAT, url: chatLink });
    expect(remote.requests).toEqual(['/im/v1/chats/oc_1']);
    expect(connectors.grant('bot', 'feishu')).toEqual([]);
    expect(remote.sent).toEqual([]);
    remote.requests.length = 0;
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

  it.each(['feishu.cn', 'larksuite.com'])('checks one %s wiki node and grants only the verified original document', async domain => {
    const remote = new FakeFeishu();
    const app = await openApplication({
      dataDir: join(dir, 'wiki'), testSimulation: true, connectorPlugins: [feishuPlugin], connectorFetch: remote.fetch,
    });
    const server = await createHttpServer(app);
    try {
      const botId = app.bots.create({ name: '资料助理' }, 'wiki-bot').bot.botId;
      await app.connectors.install('feishu', { ...CREDENTIALS, domain });
      const checked = (input: string) => server.inject({
        method: 'POST', url: '/api/connectors/feishu/resources/check', payload: { input, expectedConnectionRevision: 1 },
      });
      const grant = (resources: string[]) => server.inject({
        method: 'PUT', url: `/api/bots/${botId}/connectors/feishu`, payload: { resources, expectedConnectionRevision: 1 },
      });
      const url = `https://team.${domain}/wiki/${WIKI_NODE_ID}`;
      const page = `page:${WIKI_DOC_ID}`;
      const docPath = `/docx/v1/documents/${WIKI_DOC_ID}`;
      const root = await app.connectors.resources('feishu', 1);
      expect(root.items.some(item => item.id === page)).toBe(false);
      expect(remote.requests.some(path => path.includes('/wiki/'))).toBe(false);
      remote.requests.length = 0;
      const other = domain === 'feishu.cn' ? 'larksuite.com' : 'feishu.cn';
      expect((await checked(url.replace(domain, other))).statusCode).toBe(400);
      expect((await grant([`wiki:${WIKI_NODE_ID}`])).statusCode).toBe(400);
      expect((await grant([url])).statusCode).toBe(400);
      expect(remote.requests).toEqual([]);
      const result = await checked(`${url}/?from=copy&share=private#section`);
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json().resource).toEqual({ id: page, name: '文档 · 知识库周报', private: true, url });
      expect(remote.requests).toEqual(['/wiki/v2/spaces/get_node', docPath]);
      expect(app.connectors.grant(botId, 'feishu')).toEqual([]);
      remote.requests.length = 0;
      remote.wikiDocument = DOC_ID;
      expect((await grant([page])).statusCode).toBe(200);
      expect(app.connectors.grantView(botId, 'feishu')).toEqual({
        resources: [page], titles: { [page]: '文档 · 知识库周报' }, writable: [],
      });
      const auth = { botId, ...app.connectors.binding('feishu') };
      const read = (id: string) => app.connectors.read('feishu', 'feishu_read_doc', { page: id }, id, undefined, auth);
      expect((await read(page)).items).toMatchObject([{ page, title: '知识库周报', text: '知识库周报：本周已完成验收。' }]);
      await expect(read(PAGE)).rejects.toMatchObject({ kind: 'forbidden' });
      expect(remote.requests).toEqual([docPath, docPath, `${docPath}/raw_content`]);
      expect((await checked(url)).json().resource.id).toBe(PAGE);
      const alias = url.replace(WIKI_NODE_ID, WIKI_ALIAS_NODE_ID);
      expect((await checked(alias)).json().resource).toMatchObject({ id: PAGE, name: '文档 · 周报', url: alias });
      expect(app.connectors.grant(botId, 'feishu')).toEqual([page]);
      expect((await grant([])).statusCode).toBe(200);
      await expect(read(page)).rejects.toMatchObject({ kind: 'forbidden' });
      expect([...remote.hosts]).toEqual([`open.${domain}`]);
      expect(remote.sent).toEqual([]);
    } finally {
      await server.close();
      await app.close();
    }
  });

  it('stops before looking up the document if the deployment changes during wiki lookup', async () => {
    const remote = new FakeFeishu();
    const connectors: ConnectorService = new ConnectorService(store, secrets, [feishuPlugin], async (url, init) => {
      const response = await remote.fetch(url, init);
      if (new URL(url).pathname.endsWith('/get_node')) {
        await connectors.install('feishu', { ...CREDENTIALS, domain: 'larksuite.com' });
      }
      return response;
    });
    await connectors.install('feishu', CREDENTIALS);
    const input = `https://team.feishu.cn/wiki/${WIKI_NODE_ID}`;
    await expect(connectors.checkResource('feishu', input, 1)).rejects.toThrow('连接已变化');
    expect(remote.requests).toContain('/wiki/v2/spaces/get_node');
    expect(remote.requests.some(path => path.includes('/docx/'))).toBe(false);
    expect(connectors.installed('feishu')?.settings?.domain).toBe('larksuite.com');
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
