import { mkdirSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { ExternalActionService, EXTERNAL_ACTION, type ExternalAction } from '../src/connectors/framework/actions.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ConnectorError, type ConnectorReceipt, type ProcessConnectorPlugin } from '../src/connectors/framework/contract.js';
import { ConnectorService } from '../src/connectors/framework/service.js';
import { FileCredentials } from '../src/models/credentials.js';
import { ProductStore } from '../src/storage/product-store.js';

let dir: string;
let store: ProductStore;
let service: ConnectorService;
let credentials: FileCredentials;
let reads = 0;
let reconciles = 0;
let sendHook: (() => Promise<ConnectorReceipt>) | undefined;
let loginArgs: string[];
let beforeVerify: (() => Promise<void>) | undefined;
const readAccount = ['-e', 'process.stdout.write(require("node:fs").readFileSync("account", "utf8"))'];
const plugin: ProcessConnectorPlugin = {
  transport: 'process',
  manifest: {
    id: 'generation', name: 'Generation', description: '', version: 1,
    auth: { kind: 'local_process', fields: [], tokenUrl: '', scopesHint: '' },
    resource: { kind: 'page', label: '文档' },
    process: {
      command: process.execPath, stateEnv: [],
      login: { args: [], qrArgs: () => loginArgs },
    },
  },
  verify: async client => {
    const account = (await client.run(readAccount)).stdout;
    await beforeVerify?.();
    return { login: 'Same display name', principalKey: account };
  },
  listResources: async () => ({ items: [{ id: 'doc', name: 'Doc', private: true, url: '' }], hasMore: false }),
  readTools: [{
    name: 'read', label: '', description: '', effect: 'read', parameters: Type.Object({ page: Type.String() }),
    execute: async () => { reads += 1; return { items: [], urls: [], truncated: false }; },
  }], writeTools: [{
    name: 'write', label: '', description: '', effect: 'external_send',
    parameters: Type.Object({ page: Type.String() }),
    preview: () => ({ target: '', title: '', body: '' }),
    send: async () => sendHook ? sendHook() : ({ id: 'unused', url: '' }),
    reconcile: async (_args, { process: client }) => {
      reconciles += 1;
      const account = (await client.run(readAccount)).stdout;
      return account === 'account-a' ? { id: 'receipt-a', url: 'https://example.test/receipt' } : 'absent';
    },
  }],
};

beforeEach(async () => {
  beforeVerify = undefined;
  reads = 0;
  reconciles = 0;
  sendHook = undefined;
  dir = await mkdtemp(join(tmpdir(), 'dailybot-generation-'));
  store = new ProductStore(join(dir, 'store.sqlite'));
  credentials = new FileCredentials(join(dir, 'credentials.json'), 'error');
  service = new ConnectorService(store, credentials, [plugin], fetch,
    { stateDir: join(dir, 'state'), loginPollMs: 10 });
});
afterEach(async () => {
  await service.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});
async function login(account: string, exit = 0): Promise<void> {
  loginArgs = ['-e', `require("node:fs").writeFileSync("account", ${JSON.stringify(account)}); process.exit(${exit})`];
  await service.startLogin('generation', {});
  await expect.poll(() => service.loginView('generation').state, { timeout: 10_000 })
    .toBe(exit === 0 ? 'done' : 'failed');
}
it('failed reauthentication cannot overwrite the active credential directory', async () => {
  await login('account-a');
  await service.setGrant('bot', 'generation', ['doc']);
  await login('account-b', 1);
  expect(await (await service.connection('generation')).verify()).toMatchObject({ principalKey: 'account-a' });
  expect(service.grant('bot', 'generation')).toEqual(['doc']);
});
it('a different stable identity drops grants even when its display name is identical', async () => {
  await login('account-a');
  await service.setGrant('bot', 'generation', ['doc']);
  await login('account-b');
  expect(service.grant('bot', 'generation')).toEqual([]);
});

it('reconciliation after an account switch and reopen uses only the original immutable generation', async () => {
  await login('account-a');
  const binding = service.binding('generation');
  const now = new Date(0).toISOString();
  const action: ExternalAction = {
    actionId: 'action', proposalId: 'proposal', taskId: 'task', botId: 'bot', connectorId: 'generation',
    tool: 'write', repo: 'doc', args: { page: 'doc' }, marker: 'marker', status: 'outcome_unknown',
    connection: binding, createdAt: now, updatedAt: now,
  };
  store.put(EXTERNAL_ACTION, action.actionId, action);
  store.put('action-proposal', 'proposal', {
    proposalId: 'proposal', runId: 'run', taskId: 'task', botId: 'bot', tool: 'connector_write', args: {},
    instruction: 'write', summary: 'write', status: 'confirmed', createdAt: now, updatedAt: now,
  });
  await login('account-b');
  await service.close();
  service = new ConnectorService(store, new FileCredentials(join(dir, 'credentials.json'), 'error'), [plugin], fetch,
    { stateDir: join(dir, 'state') });
  const actions = new ExternalActionService(store, service);
  await actions.reconcile('action');
  expect(actions.get('action')).toMatchObject({ status: 'succeeded', receipt: { id: 'receipt-a' }, connection: binding });
});
it('a replacement account that needs reauthentication does not block the original generation check', async () => {
  await login('account-a');
  const binding = service.binding('generation');
  await login('account-b');
  service.markNeedsReauth('generation');

  const old = await service.boundConnection('generation', binding, true);

  expect(await old.reconcile('write', {}, 'doc', 'marker', new Date(0).toISOString()))
    .toMatchObject({ id: 'receipt-a' });
});
it('removing the connection prevents retained generations from being used for reconciliation', async () => {
  await login('account-a');
  const binding = service.binding('generation');
  await service.uninstall('generation');
  await expect(service.boundConnection('generation', binding, true)).rejects.toMatchObject({ kind: 'needs_reauth' });
});
it('removing the connection also removes the saved records of its earlier logins', async () => {
  await login('account-a');
  await login('account-b');
  expect(store.listByIdPrefix('connector-generation', 'generation:')).toHaveLength(2);

  await service.uninstall('generation');

  expect(store.listByIdPrefix('connector-generation', 'generation:')).toEqual([]);
});
it('same-account reauthentication invalidates old task revisions and pending writes but keeps resource grants', async () => {
  await login('account-a');
  const binding = service.binding('generation');
  await service.setGrant('bot', 'generation', ['doc']);
  store.put('action-proposal', 'pending', {
    proposalId: 'pending', botId: 'bot', tool: 'connector_write', args: { connectorId: 'generation' }, status: 'pending',
  });
  await login('account-a');
  expect(service.grant('bot', 'generation')).toEqual(['doc']);
  expect(service.matchesBinding('generation', binding)).toBe(false);
  expect(store.get('action-proposal', 'pending')).toMatchObject({ status: 'failed' });
});
it('identity changes pause even first-run routines of Bots whose grants were removed', async () => {
  await login('account-a');
  await service.setGrant('bot', 'generation', ['doc']);
  store.put('bot-routine', 'routine', { id: 'routine', botId: 'bot', revision: 1, paused: false });
  await login('account-b');
  expect(store.get('bot-routine', 'routine')).toMatchObject({ paused: true, revision: 2 });
});

it('re-verifying the same account of an install saved before identities keeps its grants and plans', async () => {
  await login('account-a');
  await service.setGrant('bot', 'generation', ['doc']);
  store.put('bot-routine', 'routine', { id: 'routine', botId: 'bot', revision: 1, paused: false });
  const { principalKey: _principal, ...legacy } = store.get<Record<string, unknown>>('connector-install', 'generation') ?? {};
  store.put('connector-install', 'generation', legacy);
  await service.close();
  service = new ConnectorService(store, credentials, [plugin], fetch, { stateDir: join(dir, 'state'), loginPollMs: 10 });
  expect(service.catalog()[0].install?.status).toBe('needs_reauth');

  await service.install('generation', {});

  expect(service.catalog()[0].install?.status).toBe('connected');
  expect(service.grant('bot', 'generation')).toEqual(['doc']);
  expect(store.get('bot-routine', 'routine')).toMatchObject({ paused: false, revision: 1 });
});
it('a pre-identity install re-verified under a different login drops grants and pauses plans', async () => {
  await login('account-a');
  await service.setGrant('bot', 'generation', ['doc']);
  store.put('bot-routine', 'routine', { id: 'routine', botId: 'bot', revision: 1, paused: false });
  const saved = store.get<Record<string, unknown>>('connector-install', 'generation') ?? {};
  const { principalKey: _principal, ...legacy } = saved;
  store.put('connector-install', 'generation', { ...legacy, account: { login: 'someone else' } });

  await service.install('generation', {});

  expect(service.grant('bot', 'generation')).toEqual([]);
  expect(store.get('bot-routine', 'routine')).toMatchObject({ paused: true, revision: 2 });
});
it('a pre-identity install whose program reports no identity counts every re-verify as a new account', async () => {
  // Like dayuan: a fixed login and no principal, so the same login proves nothing about the account.
  const anonymous: ProcessConnectorPlugin = {
    ...plugin,
    manifest: { ...plugin.manifest, id: 'anonymous' },
    verify: async () => ({ login: 'fixed-login' }),
  };
  await service.close();
  service = new ConnectorService(store, credentials, [anonymous], fetch, { stateDir: join(dir, 'state') });
  await service.install('anonymous', {});
  await service.setGrant('bot', 'anonymous', ['doc']);
  store.put('bot-routine', 'routine', { id: 'routine', botId: 'bot', revision: 1, paused: false });
  const { principalKey: _principal, ...legacy } = store.get<Record<string, unknown>>('connector-install', 'anonymous') ?? {};
  store.put('connector-install', 'anonymous', legacy);

  await service.install('anonymous', {});

  expect(service.grant('bot', 'anonymous')).toEqual([]);
  expect(store.get('bot-routine', 'routine')).toMatchObject({ paused: true, revision: 2 });
});
it('startup removes login directories that neither the install nor a saved login refers to', async () => {
  await login('account-a');
  await login('account-b');
  const generations = join(dir, 'state', 'generation', 'generations');
  const kept = readdirSync(generations).sort();
  mkdirSync(join(generations, 'interrupted', 'auth'), { recursive: true });
  await service.close();

  service = new ConnectorService(store, credentials, [plugin], fetch, { stateDir: join(dir, 'state'), loginPollMs: 10 });

  expect(readdirSync(generations).sort()).toEqual(kept);
  expect(kept).toHaveLength(2);
});
it('a legacy task without identity cannot acquire access to a newly connected account', async () => {
  await login('account-a');
  expect(service.matchesBinding('generation', {})).toBe(false);
});
it('explicit resource revocation stops reconciliation even if that resource is later granted again', async () => {
  await login('account-a');
  await service.setGrant('bot', 'generation', ['doc']);
  const now = new Date(0).toISOString();
  const action: ExternalAction = {
    actionId: 'revoked', proposalId: 'proposal', taskId: 'task', botId: 'bot', connectorId: 'generation',
    tool: 'write', repo: 'doc', args: { page: 'doc' }, marker: 'marker', status: 'outcome_unknown',
    connection: service.binding('generation'), createdAt: now, updatedAt: now,
  };
  store.put(EXTERNAL_ACTION, action.actionId, action);
  store.put('action-proposal', 'proposal', {
    proposalId: 'proposal', runId: 'run', taskId: 'task', botId: 'bot', tool: 'connector_write', args: {},
    instruction: 'write', summary: 'write', status: 'confirmed', createdAt: now, updatedAt: now,
  });
  await service.setGrant('bot', 'generation', []);
  await service.setGrant('bot', 'generation', ['doc']);
  const actions = new ExternalActionService(store, service);
  await actions.reconcile('revoked');
  expect(actions.get('revoked')).toMatchObject({ status: 'outcome_unknown', reconciliationRevoked: true });
});

it('cancelling during verification cannot publish a late successful identity', async () => {
  await login('account-a');
  const binding = service.binding('generation');
  let entered = false;
  let release: () => void = () => undefined;
  const hold = new Promise<void>(resolve => { release = resolve; });
  beforeVerify = async () => { entered = true; await hold; };
  loginArgs = ['-e', 'require("node:fs").writeFileSync("account", "account-b")'];
  await service.startLogin('generation', {});
  await expect.poll(() => entered, { timeout: 10_000 }).toBe(true);
  const cancelled = service.cancelLogin('generation');
  queueMicrotask(release);
  expect((await cancelled).state).toBe('cancelled');
  expect(service.binding('generation')).toEqual(binding);
});

it('revocation during credential preparation prevents the business read from being dispatched', async () => {
  await login('account-a');
  await service.setGrant('bot', 'generation', ['doc']);
  const binding = service.binding('generation');
  let entered = false;
  let release: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = credentials.read.bind(credentials);
  credentials.read = async id => { entered = true; await gate; return original(id); };
  const pending = service.read('generation', 'read', { page: 'doc' }, 'doc', undefined, { botId: 'bot', ...binding });
  await expect.poll(() => entered).toBe(true);
  await service.setGrant('bot', 'generation', []);
  release();
  await expect(pending).rejects.toMatchObject({ kind: 'forbidden' });
  expect(reads).toBe(0);
});
it('an uninstall and same-account reinstall cannot reconcile an old action with replacement credentials', async () => {
  await login('account-a');
  const binding = service.binding('generation');
  const now = new Date(0).toISOString();
  const action: ExternalAction = {
    actionId: 'old', proposalId: 'proposal', taskId: 'task', botId: 'bot', connectorId: 'generation',
    tool: 'write', repo: 'doc', args: { page: 'doc' }, marker: 'marker', status: 'outcome_unknown',
    connection: binding, createdAt: now, updatedAt: now,
  };
  store.put(EXTERNAL_ACTION, action.actionId, action);
  store.put('action-proposal', 'proposal', {
    proposalId: 'proposal', runId: 'run', taskId: 'task', botId: 'bot', tool: 'connector_write', args: {},
    instruction: 'write', summary: 'write', status: 'confirmed', createdAt: now, updatedAt: now,
  });
  await service.uninstall('generation');
  await login('account-a');
  const actions = new ExternalActionService(store, service);
  await actions.reconcile('old');
  expect(actions.get('old')).toMatchObject({ status: 'outcome_unknown', reconciliationRevoked: true });
  expect(service.binding('generation').connectionRevision).toBeGreaterThan(binding.connectionRevision);
});
it('rechecking an existing generation preserves its original binding for pending action reconciliation', async () => {
  await login('account-a');
  const binding = service.binding('generation');
  await service.install('generation', {});
  const old = await service.boundConnection('generation', binding, true);
  expect(await old.reconcile('write', {}, 'doc', 'marker', new Date(0).toISOString()))
    .toMatchObject({ id: 'receipt-a' });
});

it('revocation while a send awaits its result remains permanent when the send later becomes uncertain', async () => {
  await login('account-a');
  await service.setGrant('bot', 'generation', ['doc']);
  let entered = false;
  let release: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  sendHook = async () => { entered = true; await gate; throw new ConnectorError('uncertain', 'unknown'); };
  const now = new Date().toISOString();
  store.put('action-proposal', 'proposal', {
    proposalId: 'proposal', runId: 'run', taskId: 'task', botId: 'bot', tool: 'connector_write',
    args: { connectorId: 'generation', tool: 'write', repo: 'doc', args: { page: 'doc' }, connection: service.binding('generation') },
    instruction: 'write', summary: 'write', status: 'pending', createdAt: now, updatedAt: now,
  });
  const actions = new ExternalActionService(store, service);
  const confirming = actions.confirm('proposal', 'request');
  await expect.poll(() => entered).toBe(true);
  await service.setGrant('bot', 'generation', []);
  release();
  const card = await confirming;
  expect(actions.get(card.actionId ?? '')).toMatchObject({ status: 'outcome_unknown', reconciliationRevoked: true });
  expect(reconciles).toBe(0);
});
it('revocation during reconciliation credential preparation prevents its network dispatch', async () => {
  await login('account-a');
  await service.setGrant('bot', 'generation', ['doc']);
  const now = new Date(0).toISOString();
  const action: ExternalAction = {
    actionId: 'preparing', proposalId: 'proposal', taskId: 'task', botId: 'bot', connectorId: 'generation',
    tool: 'write', repo: 'doc', args: { page: 'doc' }, marker: 'marker', status: 'outcome_unknown',
    connection: service.binding('generation'), createdAt: now, updatedAt: now,
  };
  store.put(EXTERNAL_ACTION, action.actionId, action);
  store.put('action-proposal', 'proposal', {
    proposalId: 'proposal', runId: 'run', taskId: 'task', botId: 'bot', tool: 'connector_write', args: {},
    instruction: 'write', summary: 'write', status: 'confirmed', createdAt: now, updatedAt: now,
  });
  let entered = false;
  let release: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = credentials.read.bind(credentials);
  credentials.read = async id => { entered = true; await gate; return original(id); };
  const actions = new ExternalActionService(store, service);
  const pending = actions.reconcile('preparing');
  await expect.poll(() => entered).toBe(true);
  await service.setGrant('bot', 'generation', []);
  release();
  await pending;
  expect(actions.get('preparing')).toMatchObject({ status: 'outcome_unknown', reconciliationRevoked: true });
  expect(reconciles).toBe(0);
});
