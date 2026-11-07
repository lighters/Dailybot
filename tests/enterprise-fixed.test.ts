import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import { readEnterpriseApiKey } from '../src/models/enterprise.js';

const CODE = 'DAILYBOT-ENTERPRISE-2026';
const KEY = 'synthetic-direct-private-key';
const dirs: string[] = [];
const apps: Application[] = [];
async function open(key?: string, gateway?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-enterprise-fixed-'));
  dirs.push(dir);
  const app = await openApplication({ dataDir: dir, enterpriseApiKey: key, enterpriseGatewayUrl: gateway });
  apps.push(app);
  return { app, dir };
}
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

test('fixed code only enables a configured direct provider and never becomes upstream authentication', async () => {
  const { app, dir } = await open(KEY);
  expect(app.models.router.connected()).toBe(false);
  await expect(app.models.activateEnterprise('wrong')).rejects.toThrow('授权码');
  await app.models.activateEnterprise(CODE);
  expect(app.models.router.connected()).toBe(true);
  const credential = await app.models.credentials.read('dailybot-enterprise');
  expect(JSON.stringify(credential)).not.toContain(KEY);
  const provider = app.models.rawProviders.get('dailybot-enterprise')!;
  const auth = await app.models.models.getAuth(provider.id);
  expect(auth?.auth.apiKey).toBe(KEY);
  expect(provider.getModels()[0].baseUrl).toBe('https://s2api.yuncheng-group.com/v1');
  const server = await createHttpServer(app);
  try {
    const response = await server.inject('/api/models');
    expect(response.body).not.toContain(KEY);
    expect(response.json().enterprise).toMatchObject({ mode: 'fixed', status: 'connected' });
  } finally { await server.close(); }
  await app.close();
  apps.splice(apps.indexOf(app), 1);
  const reopened = await openApplication({ dataDir: dir, enterpriseApiKey: KEY });
  apps.push(reopened);
  expect(reopened.models.router.connected()).toBe(true);
  await reopened.models.disconnectEnterprise();
  expect(reopened.models.router.connected()).toBe(false);
});

test('missing upstream key cannot be activated by the fixed code', async () => {
  const { app } = await open();
  await expect(app.models.activateEnterprise(CODE)).rejects.toThrow('未配置');
  expect(app.models.router.connected()).toBe(false);
});

test('private key file is required to be private and is not an authorization on its own', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dailybot-fixed-file-'));
  dirs.push(dir);
  expect(await readEnterpriseApiKey(dir)).toBeUndefined();
  const path = join(dir, 'enterprise-api-key');
  await writeFile(path, KEY, { mode: 0o600 });
  const app = await openApplication({ dataDir: dir });
  apps.push(app);
  expect((await app.models.status()).enterprise).toMatchObject({ available: true, mode: 'fixed', status: 'disconnected' });
  expect(app.models.router.connected()).toBe(false);
  await app.models.activateEnterprise(CODE);
  expect(app.models.router.connected()).toBe(true);
  await chmod(path, 0o644);
  await expect(readEnterpriseApiKey(dir)).rejects.toThrow('无法读取');
  await chmod(path, 0o600);
  await writeFile(path, 'bad\nkey');
  await expect(readEnterpriseApiKey(dir)).rejects.toThrow('无法读取');
  await rm(path);
  const target = join(dir, 'private-key-fixture');
  await writeFile(target, KEY, { mode: 0o600 });
  await symlink(target, path);
  await expect(readEnterpriseApiKey(dir)).rejects.toThrow('无法读取');
});

test('changing to a gateway invalidates the saved fixed authorization without sending it to the gateway', async () => {
  const { app, dir } = await open(KEY);
  await app.models.activateEnterprise(CODE);
  await app.close();
  apps.splice(apps.indexOf(app), 1);
  const migrated = await openApplication({ dataDir: dir, enterpriseGatewayUrl: 'http://127.0.0.1:1' });
  apps.push(migrated);
  expect((await migrated.models.status()).enterprise.status).toBe('needs_reauth');
  expect(migrated.models.router.connected()).toBe(false);
});

test('a configured dynamic gateway never accepts the fixed code as a bypass', async () => {
  const { app } = await open(KEY, 'http://127.0.0.1:1');
  await expect(app.models.activateEnterprise(CODE)).rejects.toThrow('授权码');
  expect(app.models.router.connected()).toBe(false);
});
