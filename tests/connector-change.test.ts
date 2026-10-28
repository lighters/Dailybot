import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConnectorService } from '../src/connectors/framework/service.js';
import { DISCONNECT_PENDING } from '../src/contracts/domain.js';
import { FileCredentials } from '../src/models/credentials.js';
import { ProductStore } from '../src/storage/product-store.js';
import {
  accountFields,
  CHANGE_CONNECTOR as APP,
  changeFetch,
  changePlugin,
  HaltingCredentials,
  type Halt,
} from './fixtures/connector-change.js';

let dir: string;
let store: ProductStore;
let secrets: HaltingCredentials;
let connectors: ConnectorService;
const reopened: ConnectorService[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connector-change-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  secrets = new HaltingCredentials(join(dir, 'credentials.json'));
  connectors = new ConnectorService(store, secrets, [changePlugin], changeFetch);
  await connectors.install(APP, accountFields('a'));
  await connectors.setGrant('bot', APP, [(await connectors.resources(APP, 1)).items[0].id]);
});

afterEach(async () => {
  await Promise.all([connectors, ...reopened].map(service => service.close()));
  reopened.length = 0;
  store.close();
  await rm(dir, { recursive: true, force: true });
});

/** Runs a change until the credentials file stops it; the change itself never settles, like a host that died there. */
async function haltedAt(halt: Halt, change: () => Promise<unknown>): Promise<void> {
  secrets.halt = halt;
  const stopped = new Promise<void>(resolve => { secrets.halted = resolve; });
  void change().catch(() => undefined);
  await stopped;
}

/** The host after a restart: a new service over the same directory, with nothing of the old one's memory. */
async function restarted(): Promise<ConnectorService> {
  const service = new ConnectorService(store, new FileCredentials(join(dir, 'credentials.json')), [changePlugin], changeFetch);
  reopened.push(service);
  await service.recover();
  return service;
}

const token = async (service: ConnectorService) => (await service.resources(APP, 1)).items[0].id;
const grants = () => store.listWhere<{ botId: string }>('connector-grant').map(grant => grant.botId);

describe('a connection change interrupted between its two writes', () => {
  it('stopped after the replacement secret was written: the restart completes the switch to the new account', async () => {
    await haltedAt('after-write', () => connectors.install(APP, accountFields('b')));

    const service = await restarted();
    expect(service.installed(APP)).toMatchObject({ principalKey: 'app:b', status: 'connected' });
    expect(await token(service)).toBe('Bearer synthetic-b');
    expect(grants()).toEqual([]);
  });

  it('stopped before the replacement secret was written: the restart keeps the old account whole', async () => {
    await haltedAt('before-write', () => connectors.install(APP, accountFields('b')));

    const service = await restarted();
    expect(service.installed(APP)).toMatchObject({ principalKey: 'app:a', status: 'connected' });
    expect(await token(service)).toBe('Bearer synthetic-a');
    expect(grants()).toEqual(['bot']);
    await service.install(APP, accountFields('c'));
    expect(service.installed(APP)).toMatchObject({ principalKey: 'app:c', status: 'connected' });
  });

  it('stopped after the secret was deleted: the restart completes the disconnect and keeps no grant', async () => {
    await haltedAt('after-delete', () => connectors.uninstall(APP));

    const service = await restarted();
    expect(service.installed(APP)).toBeUndefined();
    expect(grants()).toEqual([]);
    expect(await new FileCredentials(join(dir, 'credentials.json')).read(APP)).toBeUndefined();
  });

  it('a disconnect that overtook a stalled replacement wins: the restart has no connection to finish', async () => {
    await haltedAt('before-write', () => connectors.install(APP, accountFields('b')));
    await connectors.uninstall(APP);

    const service = await restarted();
    expect(service.installed(APP)).toBeUndefined();
    expect(grants()).toEqual([]);
    await service.install(APP, accountFields('c'));
    expect(await token(service)).toBe('Bearer synthetic-c');
  });

  it('a reconnection refused right after its secret was written is settled by the next start, not left half done', async () => {
    // The old connection is marked as needing re-entry while the replacement is between its two writes.
    secrets.afterWrite = () => connectors.markNeedsReauth(APP);
    await expect(connectors.install(APP, accountFields('b'))).rejects.toThrow();
    expect(connectors.installed(APP)).toMatchObject({ principalKey: 'app:a', status: 'needs_reauth' });

    const service = await restarted();
    expect(service.installed(APP)).toMatchObject({ principalKey: 'app:b', status: 'connected' });
    expect(await token(service)).toBe('Bearer synthetic-b');
    expect(grants()).toEqual([]);
  });

  it('a disconnect whose secret deletion fails leaves the connection whole, now and after a restart', async () => {
    secrets.failDelete = true;
    await expect(connectors.uninstall(APP)).rejects.toThrow('synthetic credentials file fault');
    expect(connectors.installed(APP)).toMatchObject({ principalKey: 'app:a', status: 'connected' });

    const service = await restarted();
    expect(service.installed(APP)).toMatchObject({ principalKey: 'app:a', status: 'connected' });
    expect(await token(service)).toBe('Bearer synthetic-a');
    expect(grants()).toEqual(['bot']);
  });

  it('a pending disconnect left by an older build does not remove a connection made after it', async () => {
    // What an older host leaves behind: it ignores the pending record, so a reconnect on it keeps the record around.
    const revision = connectors.installed(APP)?.connectionRevision;
    store.put('connector-change', APP, { kind: 'uninstall', connectionRevision: (revision ?? 1) - 1 });

    const service = await restarted();
    expect(service.installed(APP)).toMatchObject({ principalKey: 'app:a', status: 'connected' });
    expect(await token(service)).toBe('Bearer synthetic-a');
    expect(grants()).toEqual(['bot']);
    await service.uninstall(APP);
    expect(service.installed(APP)).toBeUndefined();
  });

  it('an unreadable credentials file does not keep the host from starting; the change waits', async () => {
    await haltedAt('after-write', () => connectors.install(APP, accountFields('b')));
    await writeFile(join(dir, 'credentials.json'), '{not json');

    const service = await restarted();
    expect(service.installed(APP)).toMatchObject({ principalKey: 'app:a', status: 'connected' });
    await expect(service.resources(APP, 1)).rejects.toThrow();
  });

  // Review 2026-10-25: the uninstall branch rethrew where the replacement branch waits, and the host did not start.
  // Review 2026-10-27 (#79): it then dropped the disconnect and asked to reconnect; the disconnect now waits instead.
  it('a pending disconnect whose credentials file cannot be read lets the host start and keeps the disconnect', async () => {
    store.put('connector-change', APP, { kind: 'uninstall', connectionRevision: connectors.installed(APP)?.connectionRevision });
    await writeFile(join(dir, 'credentials.json'), '{not json');

    const service = await restarted();
    expect(service.installed(APP)?.status).not.toBe('needs_reauth');
    expect(store.get('connector-change', APP)).toMatchObject({ kind: 'uninstall' });
    expect(grants()).toEqual(['bot']);
  });

  it('a pending disconnect whose secret fails to delete at startup is kept, refused for use and finished next start', async () => {
    store.put('connector-change', APP, { kind: 'uninstall', connectionRevision: connectors.installed(APP)?.connectionRevision });
    const failing = new HaltingCredentials(join(dir, 'credentials.json'));
    failing.failDelete = true;
    const first = new ConnectorService(store, failing, [changePlugin], changeFetch);
    reopened.push(first);
    await first.recover();

    expect(first.installed(APP)?.status).not.toBe('needs_reauth');
    expect(store.get('connector-change', APP)).toMatchObject({ kind: 'uninstall' });
    // Independent review of #79: the listing says so, and a use is refused with the same words.
    expect(first.catalog().find(entry => entry.id === APP)?.install).toMatchObject({ disconnectPending: true });
    await expect(first.resources(APP, 1)).rejects.toThrow(DISCONNECT_PENDING);

    const second = await restarted();
    expect(second.installed(APP)).toBeUndefined();
    expect(store.get('connector-change', APP)).toBeUndefined();
    expect(grants()).toEqual([]);
    expect(await new FileCredentials(join(dir, 'credentials.json')).read(APP)).toBeUndefined();
  });

  it('retrying a pending disconnect preserves its intent when deleting the secret fails again', async () => {
    store.put('connector-change', APP, { kind: 'uninstall', connectionRevision: connectors.installed(APP)?.connectionRevision });
    const failing = new HaltingCredentials(join(dir, 'credentials.json'));
    failing.failDelete = true;
    const service = new ConnectorService(store, failing, [changePlugin], changeFetch);
    reopened.push(service);
    await service.recover();
    failing.failDelete = true;

    await expect(service.uninstall(APP)).rejects.toThrow('synthetic credentials file fault');
    expect(store.get('connector-change', APP)).toMatchObject({ kind: 'uninstall' });
    expect(service.catalog().find(entry => entry.id === APP)?.install).toMatchObject({ disconnectPending: true });
    await expect(service.resources(APP, 1)).rejects.toThrow(DISCONNECT_PENDING);

    const recovered = await restarted();
    expect(recovered.installed(APP)).toBeUndefined();
    expect(grants()).toEqual([]);
    expect(await new FileCredentials(join(dir, 'credentials.json')).read(APP)).toBeUndefined();
  });

  // Independent review of #79: a reconnect whose secret could not be written took the pending disconnect with it.
  it('a reconnect that fails before writing its secret keeps the unfinished disconnect', async () => {
    store.put('connector-change', APP, { kind: 'uninstall', connectionRevision: connectors.installed(APP)?.connectionRevision });
    secrets.failWrite = true;
    await expect(connectors.install(APP, accountFields('b'))).rejects.toThrow();

    expect(store.get('connector-change', APP)).toMatchObject({ kind: 'uninstall' });
    expect(connectors.catalog().find(entry => entry.id === APP)?.install).toMatchObject({ disconnectPending: true });
    const service = await restarted();
    expect(service.installed(APP)).toBeUndefined();
    expect(await new FileCredentials(join(dir, 'credentials.json')).read(APP)).toBeUndefined();
  });

  it('a change that completed leaves nothing for the restart to redo', async () => {
    await connectors.install(APP, accountFields('b'));

    const service = await restarted();
    expect(service.installed(APP)).toMatchObject({ principalKey: 'app:b', status: 'connected' });
    expect(await token(service)).toBe('Bearer synthetic-b');
  });
});
