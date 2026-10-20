import { Type } from '@earendil-works/pi-ai';
import { asArray, asRecord, asString, type ConnectorPlugin } from '../../src/connectors/framework/contract.js';
import type { ConnectorFetch } from '../../src/connectors/framework/http.js';

/** A minimal connector with a fake service, for framework tests; no real network. */
export const DEMO_TOKEN = 'demo-token-xyz';
export const DEMO_REPOS = ['acme/widgets', 'acme/gears', 'acme/bolts'];

export const demoPlugin: ConnectorPlugin = {
  manifest: {
    id: 'demo',
    name: 'Demo',
    description: '演示连接器',
    version: 1,
    apiBase: 'https://api.demo.test',
    auth: {
      kind: 'token',
      fields: [{ key: 'token', label: '令牌', sensitive: true, required: true }],
      tokenField: 'token',
      placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      tokenUrl: 'https://demo.test/tokens',
      scopesHint: '只读',
    },
    resource: { kind: 'repository', label: '仓库' },
  },
  verify: async http => ({ login: asString(asRecord(await http.getJson('/user')).login) }),
  listResources: async (http, page) => {
    const items = asArray(await http.getJson('/user/repos', { page })).map(value => {
      const repo = asString(asRecord(value).full_name);
      return { id: repo, name: repo, private: false, url: `https://demo.test/${repo}` };
    });
    return { items, hasMore: false };
  },
  readTools: [{
    name: 'demo_list_issues',
    label: '列出问题',
    description: '列出问题',
    effect: 'read',
    parameters: Type.Object({ repo: Type.String() }),
    execute: async (_args, { http, repo }) => ({ items: asArray(await http.getJson(`/repos/${repo}/issues`)), urls: [], truncated: false }),
  }],
  writeTools: [],
};

export function demoFetch(status = 200): ConnectorFetch {
  return async input => {
    const path = new URL(input).pathname;
    const body = path === '/user' ? { login: 'octo' } : path === '/user/repos' ? DEMO_REPOS.map(full_name => ({ full_name })) : [];
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
}
