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
  it('checks a single exact id without paging and refuses a different result, even if it is listed', async () => {
    const pages: number[] = [];
    const checks: string[] = [];
    const plugin = {
      ...demoPlugin,
      manifest: { ...demoPlugin.manifest, resource: { ...demoPlugin.manifest.resource, exactLookup: true } },
      listResources: async (...args: Parameters<typeof demoPlugin.listResources>) => {
        pages.push(args[1]);
        return demoPlugin.listResources(...args);
      },
      checkResource: async (...[http, input]: Parameters<NonNullable<typeof demoPlugin.checkResource>>) => {
        checks.push(input);
        return demoPlugin.checkResource!(http, input === 'acme/gears' ? 'acme/hidden' : input);
      },
    };
    const service = new ConnectorService(store, secrets, [plugin], demoFetch());
    await service.install('demo', { token: TOKEN });
    await service.setGrant('bot-1', 'demo', ['acme/hidden']);
    await expect(service.setGrant('bot-1', 'demo', ['acme/gears'])).rejects.toThrow('访问不到');
    expect(service.grant('bot-1', 'demo')).toEqual(['acme/hidden']);
    expect(checks).toEqual(['acme/hidden', 'acme/gears']);
    expect(pages).toEqual([]);
    await service.setGrant('bot-1', 'demo', ['acme/widgets', 'acme/gears']);
    expect(pages).toEqual([1]);
    expect(checks).toHaveLength(2);
  });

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
    expect(frozenConnectorGrants(store, 'bot-1')).toEqual([{
      connectorId: 'demo', principalKey: 'demo:octo', connectionRevision: 1,
      resources: ['acme/widgets', 'acme/gears'] }]);
    expect(frozenConnectorGrants(store, 'bot-2')).toEqual([]);
  });

  it('narrows a grant without asking the service, so a revoke works while it is down', async () => {
    await open().install('demo', { token: TOKEN });
    await open().setGrant('bot-1', 'demo', ['acme/widgets', 'acme/gears']);
    const down = open(demoFetch(502));
    expect(await down.setGrant('bot-1', 'demo', ['acme/gears'])).toEqual(['acme/gears']);
    await expect(down.setGrant('bot-1', 'demo', ['acme/gears', 'acme/bolts'])).rejects.toThrow();
    expect(frozenConnectorGrants(store, 'bot-1')).toEqual([{
      connectorId: 'demo', principalKey: 'demo:octo', connectionRevision: 1,
      resources: ['acme/gears'] }]);
  });

  it('refuses a change made from a stale list, so a revoke cannot drop a grant added elsewhere', async () => {
    const service = open();
    await service.install('demo', { token: TOKEN });
    await service.setGrant('bot-1', 'demo', ['acme/widgets']);
    await service.setGrant('bot-1', 'demo', ['acme/widgets', 'acme/gears']);
    await expect(service.setGrant('bot-1', 'demo', [], ['acme/widgets'])).rejects.toMatchObject({ statusCode: 409 });
    expect(service.grant('bot-1', 'demo')).toEqual(['acme/widgets', 'acme/gears']);
    expect(await service.setGrant('bot-1', 'demo', ['acme/gears'], ['acme/gears', 'acme/widgets'])).toEqual(['acme/gears']);
  });

  it('refuses a save whose unchecked resources a concurrent revoke removed while it was checking', async () => {
    const service = open();
    await service.install('demo', { token: TOKEN });
    await service.setGrant('bot-1', 'demo', ['acme/widgets']);
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const slow: ConnectorFetch = async (input, init) => {
      if (new URL(input).pathname === '/user/repos') await gate;
      return demoFetch()(input, init);
    };
    const checking = open(slow).setGrant('bot-1', 'demo', ['acme/widgets', 'acme/gears']);
    expect(await service.setGrant('bot-1', 'demo', [])).toEqual([]);
    release();
    await expect(checking).rejects.toMatchObject({ statusCode: 409 });
    expect(service.grant('bot-1', 'demo')).toEqual([]);
  });

  it('lists one Bot\'s grants with the connector name and state, leaving out empty ones', async () => {
    const service = open();
    await service.install('demo', { token: TOKEN });
    await service.setGrant('bot-1', 'demo', ['acme/widgets']);
    await service.setGrant('bot-2', 'demo', []);
    expect(service.grantsFor('bot-1')).toEqual([{
      connectorId: 'demo', connectionRevision: 1, name: 'Demo', resourceLabel: '仓库', status: 'connected',
      resources: ['acme/widgets'], titles: { 'acme/widgets': 'acme/widgets' }, writable: ['acme/widgets'],
    }]);
    expect(service.grantsFor('bot-2')).toEqual([]);
  });

  it('reads a grant saved before titles existed, with no titles, so pages fall back to the id', async () => {
    const service = open();
    await service.install('demo', { token: TOKEN });
    const updatedAt = new Date().toISOString();
    store.put('connector-grant', 'bot-1:demo', { botId: 'bot-1', connectorId: 'demo', resources: ['acme/widgets'], updatedAt });
    expect(service.grantView('bot-1', 'demo')).toEqual({ resources: ['acme/widgets'], titles: {}, writable: ['acme/widgets'] });
    expect(service.grantsFor('bot-1')[0]).toMatchObject({ resources: ['acme/widgets'], titles: {} });
    expect(frozenConnectorGrants(store, 'bot-1')).toEqual([{
      connectorId: 'demo', principalKey: 'demo:octo', connectionRevision: 1,
      resources: ['acme/widgets'] }]);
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
