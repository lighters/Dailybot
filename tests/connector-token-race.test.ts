import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Type } from '@earendil-works/pi-ai';
import { ExternalActionService } from '../src/connectors/framework/actions.js';
import type { ActionProposal } from '../src/contracts/domain.js';
import {
  asRecord,
  asString,
  ConnectorError,
  type ConnectorPlugin,
} from '../src/connectors/framework/contract.js';
import type { ConnectorFetch } from '../src/connectors/framework/http.js';
import { ConnectorService } from '../src/connectors/framework/service.js';
import { FileCredentials } from '../src/models/credentials.js';
import { ProductStore } from '../src/storage/product-store.js';

const TOKEN_SECONDS = 7200;

function deferred() {
  let resolve = () => {};
  let reject = (_error: unknown) => {};
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

class Accounts {
  exchanges = 0;
  requests: string[] = [];
  paths: string[] = [];
  nextSend: { started: ReturnType<typeof deferred>; finish: ReturnType<typeof deferred> } | undefined;
  nextRequest: { started: ReturnType<typeof deferred>; finish: ReturnType<typeof deferred>; status: number } | undefined;
  nextExchange: { started: ReturnType<typeof deferred>; finish: ReturnType<typeof deferred> } | undefined;
  fetch: ConnectorFetch = async (_url, init) => {
    const token = new Headers(init?.headers).get('authorization') ?? '';
    this.requests.push(token);
    this.paths.push(new URL(_url).pathname);
    const pending = this.nextRequest;
    this.nextRequest = undefined;
    if (pending) {
      pending.started.resolve();
      await pending.finish.promise;
    }
    return Response.json({ token }, { status: pending?.status ?? 200 });
  };

  plugin(): ConnectorPlugin {
    return {
      manifest: {
        id: 'app',
        name: 'App',
        description: 'Synthetic account service',
        version: 1,
        apiBase: 'https://app.test',
        auth: {
          kind: 'app_credentials',
          tokenField: 'secret',
          tokenUrl: 'https://app.test/apps',
          scopesHint: '',
          placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
          fields: [
            { key: 'app_id', label: 'App ID', required: true, sensitive: false },
            { key: 'secret', label: 'Secret', required: true, sensitive: true },
          ],
          exchange: async fields => {
            const token = `${fields.app_id}-${++this.exchanges}`;
            const pending = this.nextExchange;
            this.nextExchange = undefined;
            if (pending) {
              pending.started.resolve();
              await pending.finish.promise;
            }
            return { token, expiresInSeconds: TOKEN_SECONDS };
          },
        },
        resource: { kind: 'chat', label: 'Chat' },
      },
      verify: async http => ({ login: asString(asRecord(await http.getJson('/me')).token).replace('Bearer ', '').split('-')[0] }),
      listResources: async http => ({
        items: [{ id: asString(asRecord(await http.getJson('/resources')).token), name: 'Chat', private: true, url: '' }],
        hasMore: false,
      }),
      readTools: [],
      writeTools: [{
        name: 'send', label: 'Send', description: 'Synthetic write', effect: 'external_send', parameters: Type.Object({}),
        preview: () => ({ target: 'Chat', title: 'Send', body: 'Synthetic message' }),
        send: async (_args, { http }) => {
          const pending = this.nextSend;
          this.nextSend = undefined;
          if (pending) {
            pending.started.resolve();
            await pending.finish.promise;
          }
          await http.sendJson('POST', '/send', {});
          return { id: 'receipt', url: '' };
        },
        reconcile: async () => undefined,
      }],
    };
  }

  tokenPlugin(): ConnectorPlugin {
    const app = this.plugin();
    return {
      ...app,
      manifest: {
        ...app.manifest,
        auth: {
          kind: 'token', fields: app.manifest.auth.fields, tokenField: 'secret',
          placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' }, tokenUrl: 'https://app.test/apps', scopesHint: '',
        },
      },
    };
  }

  pauseNextSend() {
    const pending = { started: deferred(), finish: deferred() };
    this.nextSend = pending;
    return pending;
  }

  pauseNextRequest(status: number) {
    const pending = { started: deferred(), finish: deferred(), status };
    this.nextRequest = pending;
    return pending;
  }

  pauseNextExchange() {
    const pending = { started: deferred(), finish: deferred() };
    this.nextExchange = pending;
    return pending;
  }
}

let dir: string;
let store: ProductStore;
let connectors: ConnectorService;
let accounts: Accounts;
let now: number;
let secrets: FileCredentials;

const credentials = (id: string) => ({ app_id: id, secret: `synthetic-${id}` });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-token-race-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  accounts = new Accounts();
  now = 0;
  secrets = new FileCredentials(join(dir, 'credentials.json'));
  connectors = new ConnectorService(
    store,
    secrets,
    [accounts.plugin()],
    accounts.fetch,
    { now: () => now }
  );
});

afterEach(async () => {
  await connectors.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

async function prepareSend() {
  await connectors.install('app', credentials('old'));
  const repo = (await connectors.resources('app', 1)).items[0].id;
  await connectors.setGrant('bot', 'app', [repo]);
  const nowText = new Date().toISOString();
  const proposal: ActionProposal = {
    proposalId: 'proposal', runId: 'run', taskId: 'task', botId: 'bot', tool: 'connector_write',
    args: { connectorId: 'app', tool: 'send', repo, args: {} },
    instruction: 'Synthetic send', summary: 'Synthetic send', status: 'pending', createdAt: nowText, updatedAt: nowText,
  };
  store.put('action-proposal', proposal.proposalId, proposal);
  return { proposal, actions: new ExternalActionService(store, connectors) };
}

describe('app token credential races', () => {
  const reconnections = {
    other: credentials('new'),
    same: credentials('old'),
    rotated: { ...credentials('old'), secret: 'synthetic-old-rotated' },
  } as const;

  it.each(Object.keys(reconnections) as (keyof typeof reconnections)[])(
    'an old exchange cannot send or replace the token after reconnecting the %s account',
    async kind => {
      await connectors.install('app', credentials('old'));
      const oldConnection = await connectors.connection('app');
      now += TOKEN_SECONDS * 1000;
      const pending = accounts.pauseNextExchange();
      const inFlight = connectors.resources('app', 1).then(() => 'succeeded', () => 'rejected');
      await pending.started.promise;
      const next = reconnections[kind];
      await connectors.install('app', next);
      const currentToken = `Bearer ${next.app_id}-3`;
      const requestCount = accounts.requests.length;
      pending.finish.resolve();

      expect(await inFlight).toBe('rejected');
      await expect(oldConnection.listResources(1)).rejects.toMatchObject({ kind: 'unavailable' });
      expect(accounts.requests).toHaveLength(requestCount);
      expect((await connectors.resources('app', 1)).items[0].id).toBe(currentToken);
      expect(accounts.exchanges).toBe(3);
      expect(connectors.catalog()[0].install?.status).toBe('connected');
      expect(connectors.catalog()[0].install?.account.login).toBe(next.app_id);
      expect(await secrets.read('app')).toMatchObject({ key: next.secret });
    }
  );

  it('reads during installation cannot consume an unverified candidate account token', async () => {
    await connectors.install('app', credentials('old'));
    const pending = accounts.pauseNextRequest(200);
    const installing = connectors.install('app', credentials('new'));
    await pending.started.promise;
    const during = await connectors.resources('app', 1).then(value => value, (error: unknown) => error);
    pending.finish.resolve();
    await installing;

    expect(during).toMatchObject({ statusCode: 502 });
    expect(connectors.catalog()[0].install?.status).toBe('connected');
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer new-2');
  });

  it('a connection requested during installation cannot retain old credentials with the candidate generation', async () => {
    await connectors.install('app', credentials('old'));
    const pending = accounts.pauseNextRequest(200);
    const installing = connectors.install('app', credentials('new'));
    await pending.started.promise;
    const during = await connectors.connection('app').then(connection => ({ connection }), (error: unknown) => ({ error }));
    pending.finish.resolve();
    await installing;
    const requestCount = accounts.requests.length;

    if ('connection' in during) {
      await expect(during.connection.listResources(1)).rejects.toMatchObject({ kind: 'unavailable' });
    } else {
      expect(during.error).toMatchObject({ kind: 'unavailable' });
    }
    expect(accounts.requests).toHaveLength(requestCount);
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer new-2');
  });

  it('only one installation can validate credentials for a connector at a time', async () => {
    await connectors.install('app', credentials('old'));
    const pending = accounts.pauseNextRequest(200);
    const installing = connectors.install('app', credentials('new'));
    await pending.started.promise;
    const overlapping = await connectors.install('app', credentials('other')).then(() => undefined, (error: unknown) => error);
    pending.finish.resolve();
    await installing;

    expect(overlapping).toMatchObject({ statusCode: 409 });
    expect(connectors.catalog()[0].install?.account.login).toBe('new');
  });

  it('disconnect while candidate verification waits prevents that installation from being saved later', async () => {
    await connectors.install('app', credentials('old'));
    const pending = accounts.pauseNextRequest(200);
    const installing = connectors.install('app', credentials('new')).then(() => undefined, (error: unknown) => error);
    await pending.started.promise;
    await connectors.uninstall('app');
    pending.finish.resolve();

    expect(await installing).toMatchObject({ statusCode: 502 });
    expect(connectors.catalog()[0].install).toBeUndefined();
    expect(await secrets.read('app')).toBeUndefined();
    await connectors.install('app', credentials('new'));
    expect(connectors.catalog()[0].install?.status).toBe('connected');
  });

  it('a disconnected installation cannot recreate credentials if its pending file write starts later', async () => {
    await connectors.install('app', credentials('old'));
    const writing = deferred();
    const finish = deferred();
    const modify = secrets.modify.bind(secrets);
    secrets.modify = async (id, update) => {
      writing.resolve();
      await finish.promise;
      return modify(id, update);
    };
    const installing = connectors.install('app', credentials('new')).then(() => undefined, (error: unknown) => error);
    await writing.promise;
    await connectors.uninstall('app');
    finish.resolve();

    expect(await installing).toMatchObject({ statusCode: 502 });
    expect(await secrets.read('app')).toBeUndefined();
    expect(connectors.catalog()[0].install).toBeUndefined();
  });

  it('disconnect waits for an already queued credential write and removes its result', async () => {
    await connectors.install('app', credentials('old'));
    const writing = deferred();
    const finish = deferred();
    const modify = secrets.modify.bind(secrets);
    secrets.modify = (id, update) => modify(id, async previous => {
      const value = await update(previous);
      writing.resolve();
      await finish.promise;
      return value;
    });
    const deleting = deferred();
    const remove = secrets.delete.bind(secrets);
    secrets.delete = async id => {
      deleting.resolve();
      await remove(id);
    };
    const installing = connectors.install('app', credentials('new')).then(() => undefined, (error: unknown) => error);
    await writing.promise;
    const disconnecting = connectors.uninstall('app');
    await deleting.promise;
    finish.resolve();
    await disconnecting;

    expect(await installing).toMatchObject({ statusCode: 502 });
    expect(await secrets.read('app')).toBeUndefined();
    expect(connectors.catalog()[0].install).toBeUndefined();
  });

  it('disconnect excludes a replacement installation until credential cleanup finishes', async () => {
    await connectors.install('app', credentials('old'));
    const deleting = deferred();
    const finish = deferred();
    const remove = secrets.delete.bind(secrets);
    secrets.delete = async id => {
      deleting.resolve();
      await finish.promise;
      await remove(id);
    };
    const disconnecting = connectors.uninstall('app');
    await deleting.promise;
    const during = await connectors.install('app', credentials('new')).then(() => undefined, (error: unknown) => error);
    finish.resolve();
    await disconnecting;

    expect(during).toMatchObject({ statusCode: 409 });
    expect(await secrets.read('app')).toBeUndefined();
    expect(connectors.catalog()[0].install).toBeUndefined();
    await connectors.install('app', credentials('new'));
    expect(connectors.catalog()[0].install?.status).toBe('connected');
  });

  it('disconnect excludes saved reads and new bindings until cleanup finishes', async () => {
    await connectors.install('app', credentials('old'));
    const deleting = deferred();
    const finish = deferred();
    const remove = secrets.delete.bind(secrets);
    secrets.delete = async id => {
      deleting.resolve();
      await finish.promise;
      await remove(id);
    };
    const disconnecting = connectors.uninstall('app');
    await deleting.promise;
    const requestCount = accounts.requests.length;
    const reading = await connectors.resources('app', 1).then(value => value, (error: unknown) => error);
    const binding = await connectors.connection('app').then(value => value, (error: unknown) => error);
    finish.resolve();
    await disconnecting;

    expect(reading).toMatchObject({ statusCode: 502 });
    expect(binding).toMatchObject({ kind: 'unavailable' });
    expect(accounts.requests).toHaveLength(requestCount);
  });

  it('an interrupted installation cannot clear the disconnect exclusion while deletion is pending', async () => {
    await connectors.install('app', credentials('old'));
    const verification = accounts.pauseNextRequest(200);
    const installing = connectors.install('app', credentials('new')).catch(() => undefined);
    await verification.started.promise;
    const deleting = deferred();
    const finish = deferred();
    const remove = secrets.delete.bind(secrets);
    secrets.delete = async id => {
      deleting.resolve();
      await finish.promise;
      await remove(id);
    };
    const disconnecting = connectors.uninstall('app');
    await deleting.promise;
    verification.finish.resolve();
    await installing;
    const during = await connectors.resources('app', 1).then(value => value, (error: unknown) => error);
    finish.resolve();
    await disconnecting;

    expect(during).toMatchObject({ statusCode: 502 });
    expect(await secrets.read('app')).toBeUndefined();
    expect(connectors.catalog()[0].install).toBeUndefined();
  });

  it.each(['token', 'app'] as const)('a stale %s write refused before dispatch is failed with no external send', async kind => {
    if (kind === 'token') {
      await connectors.close();
      connectors = new ConnectorService(store, secrets, [accounts.tokenPlugin()], accounts.fetch);
    }
    const { proposal, actions } = await prepareSend();
    const pending = accounts.pauseNextSend();
    const inFlight = actions.confirm(proposal.proposalId, 'confirm');
    await pending.started.promise;
    await connectors.install('app', credentials('new'));
    pending.finish.resolve();
    const card = await inFlight;

    expect(accounts.paths.filter(path => path === '/send')).toHaveLength(0);
    expect(actions.get(card.actionId ?? '')?.status).toBe('failed');
    expect(card.status).toBe('failed');
    expect(connectors.catalog()[0].install?.status).toBe('connected');
  });

  it('a stale token exchange rejected during write preparation is failed without an external send', async () => {
    const { proposal, actions } = await prepareSend();
    now += TOKEN_SECONDS * 1000;
    const pending = accounts.pauseNextExchange();
    const inFlight = actions.confirm(proposal.proposalId, 'confirm');
    await pending.started.promise;
    await connectors.install('app', credentials('new'));
    pending.finish.resolve();
    const card = await inFlight;

    expect(accounts.paths.filter(path => path === '/send')).toHaveLength(0);
    expect(actions.get(card.actionId ?? '')?.status).toBe('failed');
    expect(card.status).toBe('failed');
    expect(connectors.catalog()[0].install?.status).toBe('connected');
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer new-3');
  });

  it('an old exchange rejected after reconnect cannot invalidate the replacement account or discard its cache', async () => {
    await connectors.install('app', credentials('old'));
    now += TOKEN_SECONDS * 1000;
    const pending = accounts.pauseNextExchange();
    const inFlight = connectors.resources('app', 1).then(() => undefined, (error: unknown) => error);
    await pending.started.promise;
    await connectors.install('app', credentials('new'));
    const requestCount = accounts.requests.length;
    pending.finish.reject(new ConnectorError('needs_reauth', 'Synthetic old credentials rejected'));

    expect(await inFlight).toMatchObject({ statusCode: 502 });
    expect(connectors.catalog()[0].install?.status).toBe('connected');
    expect(accounts.requests).toHaveLength(requestCount);
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer new-3');
    expect(accounts.exchanges).toBe(3);
  });

  it('an old exchange failing with a plain error after reconnect is a connection change, not a refusal of the new account', async () => {
    await connectors.install('app', credentials('old'));
    now += TOKEN_SECONDS * 1000;
    const pending = accounts.pauseNextExchange();
    const inFlight = connectors.resources('app', 1).then(() => undefined, (error: unknown) => error);
    await pending.started.promise;
    await connectors.install('app', credentials('new'));
    const requestCount = accounts.requests.length;
    pending.finish.reject(new TypeError('socket hang up'));

    expect(await inFlight).toMatchObject({ statusCode: 502, message: '连接已变化，请重新发起操作' });
    expect(connectors.catalog()[0].install?.status).toBe('connected');
    expect(accounts.requests).toHaveLength(requestCount);
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer new-3');
    expect(accounts.exchanges).toBe(3);
  });

  it('two exchanges of the same generation each serve their own caller and the connection stays connected', async () => {
    await connectors.install('app', credentials('old'));
    now += TOKEN_SECONDS * 1000;
    const pending = accounts.pauseNextExchange();
    const first = connectors.resources('app', 1);
    await pending.started.promise;
    // Both tokens belong to the same account and secret; which one the cache keeps afterwards is not a promise.
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer old-3');
    pending.finish.resolve();

    expect((await first).items[0].id).toBe('Bearer old-2');
    expect((await connectors.resources('app', 1)).items[0].id).toMatch(/^Bearer old-[23]$/);
    expect(accounts.exchanges).toBe(3);
    expect(connectors.catalog()[0].install?.status).toBe('connected');
  });

  it('an old read returning HTTP 401 cannot invalidate a replacement account', async () => {
    await connectors.install('app', credentials('old'));
    const pending = accounts.pauseNextRequest(401);
    const inFlight = connectors.resources('app', 1).then(() => undefined, (error: unknown) => error);
    await pending.started.promise;
    await connectors.install('app', credentials('new'));
    pending.finish.resolve();

    expect(await inFlight).toMatchObject({ statusCode: 502 });
    expect(connectors.catalog()[0].install?.status).toBe('connected');
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer new-2');
    expect(accounts.exchanges).toBe(2);
  });

  it('an old confirmed send returning HTTP 401 cannot invalidate a replacement account', async () => {
    const { proposal, actions } = await prepareSend();
    const pending = accounts.pauseNextRequest(401);
    const inFlight = actions.confirm(proposal.proposalId, 'confirm');
    await pending.started.promise;
    await connectors.install('app', credentials('new'));
    pending.finish.resolve();

    expect((await inFlight).status).toBe('failed');
    expect(connectors.catalog()[0].install?.status).toBe('connected');
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer new-2');
    expect(accounts.exchanges).toBe(2);
  });

  it('a token connection old HTTP 401 cannot invalidate the replacement account', async () => {
    await connectors.close();
    connectors = new ConnectorService(store, secrets, [accounts.tokenPlugin()], accounts.fetch);
    await connectors.install('app', credentials('old'));
    const pending = accounts.pauseNextRequest(401);
    const inFlight = connectors.resources('app', 1).then(() => undefined, (error: unknown) => error);
    await pending.started.promise;
    await connectors.install('app', credentials('new'));
    pending.finish.resolve();

    expect(await inFlight).toMatchObject({ statusCode: 502 });
    expect(connectors.catalog()[0].install?.status).toBe('connected');
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer synthetic-new');
  });

  it('a current account send HTTP 401 still marks that account as requiring reconnection', async () => {
    const { proposal, actions } = await prepareSend();
    const pending = accounts.pauseNextRequest(401);
    const inFlight = actions.confirm(proposal.proposalId, 'confirm');
    await pending.started.promise;
    pending.finish.resolve();

    expect((await inFlight).status).toBe('failed');
    expect(connectors.catalog()[0].install?.status).toBe('needs_reauth');
  });

  it('a restored current account HTTP 401 still requires reconnection when its generation starts at zero', async () => {
    const { proposal } = await prepareSend();
    await connectors.close();
    connectors = new ConnectorService(store, secrets, [accounts.plugin()], accounts.fetch);
    const actions = new ExternalActionService(store, connectors);
    const pending = accounts.pauseNextRequest(401);
    const inFlight = actions.confirm(proposal.proposalId, 'confirm');
    await pending.started.promise;
    pending.finish.resolve();

    expect((await inFlight).status).toBe('failed');
    expect(connectors.catalog()[0].install?.status).toBe('needs_reauth');
  });

  it('a dispatched send whose network result is unknown stays unknown after switching accounts', async () => {
    const { proposal, actions } = await prepareSend();
    const pending = accounts.pauseNextRequest(200);
    const inFlight = actions.confirm(proposal.proposalId, 'confirm');
    await pending.started.promise;
    await connectors.install('app', credentials('new'));
    pending.finish.reject(new Error('Synthetic lost response'));

    const card = await inFlight;
    expect(actions.get(card.actionId ?? '')?.status).toBe('outcome_unknown');
    expect(accounts.paths.filter(path => path === '/send')).toHaveLength(1);
    expect(connectors.catalog()[0].install?.status).toBe('connected');
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer new-2');
    expect(accounts.exchanges).toBe(2);
  });

  it('an exchange that completes after disconnect cannot send or populate the next connection', async () => {
    await connectors.install('app', credentials('old'));
    now += TOKEN_SECONDS * 1000;
    const pending = accounts.pauseNextExchange();
    const inFlight = connectors.resources('app', 1).then(() => 'succeeded', () => 'rejected');
    await pending.started.promise;
    await connectors.uninstall('app');
    const requestCount = accounts.requests.length;
    pending.finish.resolve();

    expect(await inFlight).toBe('rejected');
    expect(accounts.requests).toHaveLength(requestCount);
    expect(connectors.catalog()[0].install).toBeUndefined();
    await connectors.install('app', credentials('new'));
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer new-3');
    expect(connectors.catalog()[0].install?.status).toBe('connected');
  });

  it('disconnect invalidates an old exchange before credential deletion has finished', async () => {
    await connectors.install('app', credentials('old'));
    now += TOKEN_SECONDS * 1000;
    const exchange = accounts.pauseNextExchange();
    const inFlight = connectors.resources('app', 1).then(() => 'succeeded', () => 'rejected');
    await exchange.started.promise;
    const deleting = deferred();
    const finishDelete = deferred();
    const remove = secrets.delete.bind(secrets);
    secrets.delete = async id => {
      deleting.resolve();
      await finishDelete.promise;
      await remove(id);
    };
    const disconnect = connectors.uninstall('app');
    await deleting.promise;
    const requestCount = accounts.requests.length;
    exchange.finish.resolve();
    const result = await inFlight;
    finishDelete.resolve();
    await disconnect;

    expect(result).toBe('rejected');
    expect(accounts.requests).toHaveLength(requestCount);
    expect(connectors.catalog()[0].install).toBeUndefined();
  });

  it('a previously bound connection cannot use a replacement account token from the cache', async () => {
    await connectors.install('app', credentials('old'));
    const oldConnection = await connectors.connection('app');
    await connectors.install('app', credentials('new'));
    const requestCount = accounts.requests.length;

    await expect(oldConnection.listResources(1)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(accounts.requests).toHaveLength(requestCount);
    expect((await connectors.resources('app', 1)).items[0].id).toBe('Bearer new-2');
    expect(connectors.catalog()[0].install?.status).toBe('connected');
  });
});
