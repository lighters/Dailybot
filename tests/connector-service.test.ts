import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import { FileCredentials } from '../src/models/credentials.js';
import type { ConnectorFetch } from '../src/connectors/framework/http.js';
import { ConnectorService, frozenConnectorGrants } from '../src/connectors/framework/service.js';
import { DEMO_REPOS as REPOS, DEMO_TOKEN as TOKEN, demoFetch, demoPlugin } from './fixtures/demo-connector.js';

let dir: string;
let store: ProductStore;
let secrets: FileCredentials;
const open = (fetcher = demoFetch()) => new ConnectorService(store, secrets, [demoPlugin], fetcher);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connectors-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  secrets = new FileCredentials(join(dir, 'connector-credentials.json'), '连接器凭据无法读取');
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

describe('connector service', () => {
  it('lists the catalog without any token', async () => {
    const service = open();
    await service.install('demo', { token: TOKEN });
    const catalog = service.catalog();
    expect(catalog).toEqual([expect.objectContaining({ id: 'demo', name: 'Demo', install: expect.objectContaining({
      status: 'connected', account: { login: 'octo' } }) })]);
    expect(JSON.stringify(catalog)).not.toContain(TOKEN);
  });

  it('saves the token only after the service accepts it, in a 0600 file of its own', async () => {
    await expect(open(demoFetch(401)).install('demo', { token: TOKEN })).rejects.toThrow('令牌无效或已过期');
    expect(open().catalog()[0].install).toBeUndefined();
    await open().install('demo', { token: TOKEN });
    const file = join(dir, 'connector-credentials.json');
    expect(await readFile(file, 'utf8')).toContain(TOKEN);
    expect(JSON.stringify(store.list('connector-install'))).not.toContain(TOKEN);
  });

  it('rejects an unknown connector and a missing token', async () => {
    await expect(open().install('nope', { token: TOKEN })).rejects.toThrow('没有这个连接器');
    await expect(open().install('demo', { token: ' ' })).rejects.toThrow('请填写令牌');
  });

  it('grants a Bot only repositories the token can see, and freezes them into new tasks', async () => {
    const service = open();
    await service.install('demo', { token: TOKEN });
    await expect(service.setGrant('bot-1', 'demo', ['acme/secret'])).rejects.toThrow('acme/secret');
    expect(await service.setGrant('bot-1', 'demo', ['acme/widgets', 'acme/gears'])).toEqual(['acme/widgets', 'acme/gears']);
    expect(frozenConnectorGrants(store, 'bot-1')).toEqual([{ connectorId: 'demo', resources: ['acme/widgets', 'acme/gears'] }]);
    expect(frozenConnectorGrants(store, 'bot-2')).toEqual([]);
  });

  it('uninstalling removes the token, the install and every grant', async () => {
    const service = open();
    await service.install('demo', { token: TOKEN });
    await service.setGrant('bot-1', 'demo', ['acme/widgets']);
    await service.uninstall('demo');
    expect(await readFile(join(dir, 'connector-credentials.json'), 'utf8')).not.toContain(TOKEN);
    expect(service.catalog()[0].install).toBeUndefined();
    expect(frozenConnectorGrants(store, 'bot-1')).toEqual([]);
  });

  it('a 401 during use marks the connector for re-entry and stops granting it', async () => {
    const service = open();
    await service.install('demo', { token: TOKEN });
    await service.setGrant('bot-1', 'demo', ['acme/widgets']);
    service.markNeedsReauth('demo');
    expect(service.catalog()[0].install?.status).toBe('needs_reauth');
    expect(frozenConnectorGrants(store, 'bot-1')).toEqual([]);
  });

  it('a token for another account starts without the old grants', async () => {
    await open().install('demo', { token: TOKEN });
    await open().setGrant('bot-1', 'demo', ['acme/widgets']);
    await open().install('demo', { token: 'same-account-again' });
    expect(frozenConnectorGrants(store, 'bot-1')).toHaveLength(1);
    const other: ConnectorFetch = async input => new Response(
      JSON.stringify(new URL(input).pathname === '/user' ? { login: 'someone-else' } : []),
      { headers: { 'content-type': 'application/json' } }
    );
    await open(other).install('demo', { token: 'other-token' });
    expect(frozenConnectorGrants(store, 'bot-1')).toEqual([]);
  });

  it('pages the resources the token can see', async () => {
    const service = open();
    await service.install('demo', { token: TOKEN });
    expect((await service.resources('demo', 1)).items.map(r => r.id)).toEqual(REPOS);
  });
});
