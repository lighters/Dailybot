import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Type } from '@earendil-works/pi-ai';
import { ExternalActionService } from '../src/connectors/framework/actions.js';
import { asRecord, asString, type ConnectorPlugin } from '../src/connectors/framework/contract.js';
import type { ConnectorFetch } from '../src/connectors/framework/http.js';
import { ConnectorService } from '../src/connectors/framework/service.js';
import { FileCredentials } from '../src/models/credentials.js';
import { ProductStore } from '../src/storage/product-store.js';

/** Each request the synthetic service saw: the token it carried and the path. */
let requests: { token: string; path: string }[];
let dir: string;
let store: ProductStore;
let secrets: FileCredentials;
let connectors: ConnectorService;
let actions: ExternalActionService;

const fetcher: ConnectorFetch = async (url, init) => {
  const token = new Headers(init?.headers).get('authorization') ?? '';
  requests.push({ token, path: new URL(url).pathname });
  if (new URL(url).pathname === '/sent') return Response.json({ items: [] });
  return Response.json({ login: token.replace('Bearer synthetic-', '') });
};

const plugin: ConnectorPlugin = {
  manifest: {
    id: 'app',
    name: 'App',
    description: 'Synthetic account service',
    version: 1,
    apiBase: 'https://app.test',
    auth: {
      kind: 'token',
      tokenField: 'token',
      tokenUrl: 'https://app.test/tokens',
      scopesHint: '',
      placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
      fields: [{ key: 'token', label: 'Token', required: true, sensitive: true }],
    },
    resource: { kind: 'chat', label: 'Chat' },
  },
  verify: async http => ({ login: asString(asRecord(await http.getJson('/me')).login) }),
  listResources: async () => ({ items: [{ id: 'chat', name: 'Chat', private: true, url: '' }], hasMore: false }),
  readTools: [],
  writeTools: [{
    name: 'send',
    label: 'Send',
    description: 'Synthetic write',
    effect: 'external_send',
    parameters: Type.Object({}),
    preview: () => ({ target: 'Chat', title: 'Send', body: 'Synthetic message' }),
    send: async (_args, { http }) => {
      await http.sendJson('POST', '/send', {});
      return { id: 'receipt', url: '' };
    },
    // The synthetic list never shows the marker, so a check that ran would settle the action as not sent.
    reconcile: async (_args, { http }) => {
      await http.getJson('/sent');
      return 'absent';
    },
  }],
};

function pendingCard(proposalId: string): void {
  const now = new Date().toISOString();
  store.put('action-proposal', proposalId, {
    proposalId, runId: 'run', taskId: 'task', botId: 'bot', tool: 'connector_write',
    args: { connectorId: 'app', tool: 'send', repo: 'chat', args: {}, connection: connectors.binding('app') },
    instruction: 'send', summary: 'send', status: 'pending', createdAt: now, updatedAt: now,
  });
}

beforeEach(async () => {
  requests = [];
  dir = await mkdtemp(join(tmpdir(), 'dailybot-binding-'));
  store = new ProductStore(join(dir, 'store.sqlite'));
  secrets = new FileCredentials(join(dir, 'credentials.json'), 'error');
  connectors = new ConnectorService(store, secrets, [plugin], fetcher);
  actions = new ExternalActionService(store, connectors);
});

afterEach(async () => {
  await connectors.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

it('a connection saved before bindings existed still sends a confirmed write', async () => {
  await connectors.install('app', { token: 'synthetic-A' });
  await connectors.setGrant('bot', 'app', ['chat']);
  // The record an older host wrote: no stable principal and no revision.
  const saved = asRecord(store.get('connector-install', 'app'));
  const { principalKey: _principal, connectionRevision: _revision, ...legacy } = saved;
  store.put('connector-install', 'app', legacy);
  pendingCard('legacy');

  const card = await actions.confirm('legacy', 'request');

  expect(card).toMatchObject({ status: 'confirmed' });
  expect(actions.get(card.actionId ?? '')).toMatchObject({ status: 'succeeded' });
  expect(requests.filter(request => request.path === '/send')).toHaveLength(1);
});
