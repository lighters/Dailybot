import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ConnectorService } from '../../src/connectors/framework/service.js';
import { DISCONNECT_PENDING } from '../../src/contracts/domain.js';
import { ProductStore } from '../../src/storage/product-store.js';
import { accountFields, CHANGE_CONNECTOR, changeFetch, changePlugin, HaltingCredentials } from './connector-change.js';

const MODES = ['install-crash', 'uninstall-crash', 'uninstall-retry-crash', 'recover'];
const [mode, directory] = process.argv.slice(2);
if (!directory || !MODES.includes(mode ?? '')) throw new Error('usage: <install-crash|uninstall-crash|recover> <dir>');
await mkdir(directory, { recursive: true });
const store = new ProductStore(join(directory, 'product.sqlite'));
const secrets = new HaltingCredentials(join(directory, 'credentials.json'));
const service = new ConnectorService(store, secrets, [changePlugin], changeFetch);

export interface RecoveredState {
  event: 'recovered';
  install: { principalKey?: string; status: string } | undefined;
  grants: number;
  /** The resource id a read returns, which is the token, which is the secret the host used; or the read's failure. */
  resource: string | undefined;
  secret: 'present' | 'absent';
}

if (mode === 'recover') {
  await service.recover();
  const install = service.installed(CHANGE_CONNECTOR);
  const resource = install
    ? await service.resources(CHANGE_CONNECTOR, 1).then(page => page.items[0].id, (error: unknown) => `error: ${(error as Error).message}`)
    : undefined;
  const state: RecoveredState = {
    event: 'recovered',
    install: install ? { principalKey: install.principalKey, status: install.status } : undefined,
    grants: store.listWhere('connector-grant').length,
    resource,
    secret: (await secrets.read(CHANGE_CONNECTOR)) ? 'present' : 'absent',
  };
  process.send?.(state);
  await service.close();
  store.close();
  process.disconnect?.();
} else {
  await service.install(CHANGE_CONNECTOR, accountFields('a'));
  const repo = (await service.resources(CHANGE_CONNECTOR, 1)).items[0].id;
  await service.setGrant('bot', CHANGE_CONNECTOR, [repo]);
  if (mode === 'uninstall-retry-crash') {
    store.put('connector-change', CHANGE_CONNECTOR, {
      kind: 'uninstall', connectionRevision: service.installed(CHANGE_CONNECTOR)?.connectionRevision,
    });
    secrets.failDelete = true;
    await service.recover();
    secrets.failDelete = true;
    await assert.rejects(service.uninstall(CHANGE_CONNECTOR), /synthetic credentials file fault/u);
    assert.equal(store.get<{ kind: string }>('connector-change', CHANGE_CONNECTOR)?.kind, 'uninstall');
    await assert.rejects(service.resources(CHANGE_CONNECTOR, 1), error => error instanceof Error && error.message === DISCONNECT_PENDING);
    process.on('message', () => undefined);
    process.send?.({ event: 'boundary' });
  } else {
    secrets.halt = mode === 'install-crash' ? 'after-write' : 'after-delete';
    secrets.halted = () => process.send?.({ event: 'boundary' });
    // Never settles: the parent kills this process at the boundary.
    void (mode === 'install-crash'
      ? service.install(CHANGE_CONNECTOR, accountFields('b'))
      : service.uninstall(CHANGE_CONNECTOR));
  }
}
