import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Type } from '@earendil-works/pi-ai';
import { EXTERNAL_ACTION, ExternalActionService, type ExternalAction } from '../src/connectors/framework/actions.js';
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

function unknownAction(actionId: string): void {
  const then = new Date(0).toISOString();
  const action: ExternalAction = {
    actionId, proposalId: 'proposal', taskId: 'task', botId: 'bot', connectorId: 'app',
    tool: 'send', repo: 'chat', args: {}, marker: `dailybot:${actionId}`, status: 'outcome_unknown',
    connection: connectors.binding('app'), createdAt: then, updatedAt: then,
  };
  store.put(EXTERNAL_ACTION, actionId, action);
  store.put('action-proposal', 'proposal', {
    proposalId: 'proposal', runId: 'run', taskId: 'task', botId: 'bot', tool: 'connector_write', args: {},
    instruction: 'send', summary: 'send', status: 'confirmed', createdAt: then, updatedAt: then,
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

it('a token connection saved before bindings existed keeps its grants when the same account re-checks', async () => {
  await connectors.install('app', { token: 'synthetic-A' });
  await connectors.setGrant('bot', 'app', ['chat']);
  const { principalKey: _principal, connectionRevision: _revision, ...legacy } = asRecord(store.get('connector-install', 'app'));
  store.put('connector-install', 'app', legacy);

  await connectors.install('app', { token: 'synthetic-A' });

  expect(connectors.grant('bot', 'app')).toEqual(['chat']);
});

it('a token connection saved before bindings existed drops grants and pauses plans for another account', async () => {
  await connectors.install('app', { token: 'synthetic-A' });
  await connectors.setGrant('bot', 'app', ['chat']);
  store.put('bot-routine', 'routine', { id: 'routine', botId: 'bot', revision: 1, paused: false });
  const { principalKey: _principal, connectionRevision: _revision, ...legacy } = asRecord(store.get('connector-install', 'app'));
  store.put('connector-install', 'app', legacy);

  await connectors.install('app', { token: 'synthetic-B' });

  expect(connectors.grant('bot', 'app')).toEqual([]);
  expect(store.get('bot-routine', 'routine')).toMatchObject({ paused: true, revision: 2 });
});

it('reconciliation with the account that sent reads back with that account', async () => {
  await connectors.install('app', { token: 'synthetic-A' });
  unknownAction('original');

  await actions.reconcile('original');

  expect(requests.filter(request => request.path === '/sent')).toEqual([{ token: 'Bearer synthetic-A', path: '/sent' }]);
  expect(actions.get('original')).toMatchObject({ status: 'not_sent' });
});

it('an uncertain write that can no longer be checked says so instead of 正在核对', async () => {
  await connectors.install('app', { token: 'synthetic-A' });
  unknownAction('disconnected');
  await connectors.uninstall('app');

  const card = await actions.reconcile('disconnected');

  expect(actions.get('disconnected')).toMatchObject({ status: 'outcome_unknown', reconciliationRevoked: true });
  expect(card.result?.summary).toContain('不再自动核对');
  expect(requests.filter(request => request.path === '/sent')).toEqual([]);
});

it('an uncertain write saved before bindings existed is left for a manual check', async () => {
  await connectors.install('app', { token: 'synthetic-A' });
  unknownAction('legacy');
  const { connection: _binding, ...legacy } = asRecord(store.get(EXTERNAL_ACTION, 'legacy'));
  store.put(EXTERNAL_ACTION, 'legacy', legacy);

  const card = await actions.reconcile('legacy');

  expect(card.result?.summary).toContain('不再自动核对');
  expect(requests.filter(request => request.path === '/sent')).toEqual([]);
});

it('an account switched while reconciliation reads credentials never checks with the new account', async () => {
  await connectors.install('app', { token: 'synthetic-A' });
  unknownAction('original');
  let entered: () => void = () => undefined;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  let release: () => void = () => undefined;
  const held = new Promise<void>(resolve => { release = resolve; });
  const read = secrets.read.bind(secrets);
  secrets.read = async id => {
    secrets.read = read;
    entered();
    await held;
    return read(id);
  };

  const reconciling = actions.reconcile('original');
  await reading;
  await connectors.install('app', { token: 'synthetic-B' });
  release();
  await reconciling;

  expect(requests.filter(request => request.path === '/sent')).toEqual([]);
  expect(actions.get('original')).toMatchObject({ status: 'outcome_unknown' });
});
