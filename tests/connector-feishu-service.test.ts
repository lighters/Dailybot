import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asRecord } from '../src/connectors/framework/contract.js';
import type { ConnectorFetch } from '../src/connectors/framework/http.js';
import { ConnectorService } from '../src/connectors/framework/service.js';
import { feishuPlugin } from '../src/connectors/plugins/feishu/index.js';
import { FileCredentials } from '../src/models/credentials.js';
import { ProductStore } from '../src/storage/product-store.js';

const APP_ID = 'cli_test';
const APP_SECRET = 'feishu-secret-xyz';
const DOC_ID = 'doxcnAJ9VRRJqVMYZ1MyKnavXWe';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const ok = (data: unknown) => json({ code: 0, msg: 'success', data });

/** A fake open.feishu.cn: the secret buys a token, and only the newest token is accepted. */
class FakeFeishu {
  exchanges = 0;
  revokeNext = false;
  sent: Record<string, unknown>[] = [];
  /** What GET /im/v1/messages lists; undefined lists one plain message. */
  messages: Record<string, unknown>[] | undefined;
  hosts = new Set<string>();
  fetch: ConnectorFetch = async (input, init) => {
    const url = new URL(input);
    this.hosts.add(url.host);
    const path = url.pathname.replace(/^\/open-apis/u, '');
    if (path === '/auth/v3/tenant_access_token/internal') {
      const body = asRecord(JSON.parse(String(init?.body)));
      if (body.app_id !== APP_ID || body.app_secret !== APP_SECRET) return json({ code: 10014, msg: 'app secret invalid' });
      this.exchanges++;
      return json({ code: 0, msg: 'ok', tenant_access_token: `t-${this.exchanges}`, expire: 7200 });
    }
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Bearer t-${this.exchanges}` || this.revokeNext) {
      this.revokeNext = false;
      // Feishu answers a dead token with HTTP 400 and the code in the body.
      return json({ code: 99991663, msg: 'Invalid access token' }, 400);
    }
    if (path === '/bot/v3/info') {
      return json({ code: 0, msg: 'ok', bot: { app_name: '周报助手', open_id: 'ou_bot', activate_status: 2 } });
    }
    if (path === '/im/v1/chats') return ok({ items: [{ chat_id: 'oc_1', name: '周会群' }], has_more: false });
    if (path === '/drive/v1/files') return ok({ files: [{ token: DOC_ID, name: '周报', type: 'docx', url: '' }] });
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

describe('feishu connector through the connector service', () => {
  it('reads back only messages its own app sent: the framework hands reconcile the connected app id', async () => {
    const feishu = new FakeFeishu();
    const connectors = new ConnectorService(store, secrets, [feishuPlugin], feishu.fetch);
    await connectors.install('feishu', { app_id: APP_ID, app_secret: APP_SECRET });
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
    expect(await reconcile()).toMatchObject({ id: 'om_ours' });
    feishu.messages = [sent('om_other_bot', 'cli_other')];
    expect(await reconcile()).toBe('absent');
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
