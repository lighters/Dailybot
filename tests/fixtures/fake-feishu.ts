import { asRecord } from '../../src/connectors/framework/contract.js';
import type { ConnectorFetch } from '../../src/connectors/framework/http.js';

export const APP_ID = 'cli_test';
export const APP_SECRET = 'feishu-secret-xyz';
export const DOC_ID = 'doxcnAJ9VRRJqVMYZ1MyKnavXWe';
export const WIKI_NODE_ID = 'wikcnAJ9VRRJqVMYZ1MyKnavXWe';
export const WIKI_DOC_ID = 'doxcnBJ9VRRJqVMYZ1MyKnavXWe';
export const WIKI_ALIAS_NODE_ID = 'wikcnBJ9VRRJqVMYZ1MyKnavXWe';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const ok = (data: unknown) => json({ code: 0, msg: 'success', data });

/** Both fake deployments intentionally return the same account and resource ids, but accept disjoint tokens. */
export class FakeFeishu {
  exchanges = 0;
  revokeNext = false;
  disabled = false;
  wikiDocument = WIKI_DOC_ID;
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
    if (path === '/wiki/v2/spaces/get_node') {
      const token = url.searchParams.get('token');
      if (init?.method !== 'GET' || url.searchParams.size !== 1) return json({ code: 131002 }, 400);
      const doc = token === WIKI_NODE_ID ? this.wikiDocument : token === WIKI_ALIAS_NODE_ID ? DOC_ID : undefined;
      if (!doc) return json({ code: 131005 }, 400);
      return ok({ node: { node_token: token, node_type: 'origin', obj_type: 'docx', obj_token: doc, title: '节点名称' } });
    }
    if (path === `/docx/v1/documents/${WIKI_DOC_ID}`) return ok({ document: { document_id: WIKI_DOC_ID, title: '知识库周报' } });
    if (path === `/docx/v1/documents/${WIKI_DOC_ID}/raw_content`) return ok({ content: '知识库周报：本周已完成验收。' });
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
