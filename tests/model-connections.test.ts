import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { OAuthCredential, Provider } from '@earendil-works/pi-ai';
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication, type Application } from '../src/app/bootstrap.js';

const SECRET = 'sk-test-SECRET-123';
const CONTEXT_WINDOW = 128_000;
const COST = { input: 1, output: 3, cacheRead: 0, cacheWrite: 0 };
const AUTH_URL = 'https://login.example.test/authorize?state=abc';
const OAUTH_EXPIRES_MS = 3_600_000;
const CATALOG_ERROR = '模型授权存储无法读取，请检查后重试';

interface ConnectionView {
  providerId: string;
  name: string;
  status: string;
  connectedType?: string;
  authTypes: { type: string; name: string; subscription: boolean }[];
}

let dir: string;
let app: Application | undefined;
let server: Awaited<ReturnType<typeof createHttpServer>> | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-connections-'));
});

afterEach(async () => {
  await server?.close();
  await app?.close();
  server = undefined;
  app = undefined;
  await rm(dir, { recursive: true, force: true });
});

function base(providerId: string): Provider {
  const handle = fauxProvider({
    provider: providerId,
    models: [{ id: `${providerId}-1`, reasoning: false, contextWindow: CONTEXT_WINDOW, cost: COST }],
  });
  return handle.provider;
}

// Resolves only after a key is stored, like a real api-key provider with no ambient credentials.
function keyProvider(providerId: string, failWith?: string): Provider {
  return {
    ...base(providerId),
    auth: {
      apiKey: {
        name: `${providerId} key`,
        login: async interaction => {
          const key = await interaction.prompt({ type: 'secret', message: 'API key' });
          if (failWith) throw new Error(`${failWith} ${key}`);
          return { type: 'api_key', key };
        },
        resolve: async ({ credential }) => (credential?.key ? { auth: { apiKey: credential.key } } : undefined),
      },
    },
  };
}

function oauthProvider(providerId: string): Provider {
  return {
    ...base(providerId),
    auth: {
      oauth: {
        name: `${providerId} account`,
        isSubscription: true,
        login: async interaction => {
          interaction.notify({ type: 'auth_url', url: AUTH_URL });
          return new Promise<OAuthCredential>((_resolve, reject) => {
            interaction.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
          });
        },
        refresh: async credential => credential,
        toAuth: async credential => ({ apiKey: credential.access }),
      },
    },
  };
}

async function open(providers: Provider[] = []): Promise<Application> {
  app = await openApplication({ dataDir: dir, delayMs: 1, testProviders: providers });
  server = await createHttpServer(app);
  return app;
}

async function listConnections(): Promise<ConnectionView[]> {
  const response = await server!.inject('/api/models');
  return response.json().connections;
}

async function saveKey(providerId: string, key: string) {
  return server!.inject({ method: 'POST', url: `/api/models/connections/${providerId}/api-key`, payload: { key } });
}

function rank(connection: ConnectionView): number {
  if (connection.status !== 'disconnected') return 0;
  return connection.authTypes.some(auth => auth.subscription) ? 1 : 2;
}

test('connections list Pi providers with their auth types and sort connected first', async () => {
  await open([keyProvider('fake-key'), oauthProvider('fake-oauth')]);
  expect((await saveKey('fake-key', SECRET)).statusCode).toBe(200);
  const connections = await listConnections();
  const ids = connections.map(connection => connection.providerId);
  expect(connections[0]).toMatchObject({ providerId: 'fake-key', status: 'connected', connectedType: 'api_key' });
  expect(connections[0].authTypes).toEqual([{ type: 'api_key', name: 'fake-key key', subscription: false }]);
  const oauth = connections.find(connection => connection.providerId === 'fake-oauth');
  expect(oauth).toMatchObject({ status: 'disconnected' });
  expect(oauth?.authTypes).toEqual([{ type: 'oauth', name: 'fake-oauth account', subscription: true }]);
  expect(ids).toContain('openai');
  expect(ids).not.toContain('faux');
  expect(ids).not.toContain('dailybot');
  const ranks = connections.map(rank);
  expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  for (let index = 1; index < connections.length; index++) {
    if (ranks[index] === ranks[index - 1]) {
      expect(connections[index - 1].name.localeCompare(connections[index].name)).toBeLessThanOrEqual(0);
    }
  }
});

test('unknown and reserved provider ids return 404', async () => {
  await open();
  for (const providerId of ['nope', 'faux', 'dailybot']) {
    const prefix = `/api/models/connections/${providerId}`;
    const results = [
      await server!.inject({ method: 'POST', url: `${prefix}/login`, payload: { type: 'oauth' } }),
      await server!.inject({ method: 'POST', url: `${prefix}/login/callback`, payload: { callbackUrl: 'http://x' } }),
      await server!.inject({ method: 'POST', url: `${prefix}/login/cancel` }),
      await saveKey(providerId, SECRET),
      await server!.inject({ method: 'DELETE', url: prefix }),
    ];
    for (const result of results) {
      expect(result.statusCode).toBe(404);
      expect(result.json().error).toBe('模型服务不存在');
    }
  }
});

test('a second concurrent oauth login is rejected', async () => {
  await open([oauthProvider('fake-oauth-a'), oauthProvider('fake-oauth-b')]);
  const first = await server!.inject({ method: 'POST', url: '/api/models/connections/fake-oauth-a/login', payload: { type: 'oauth' } });
  expect(first.statusCode).toBe(200);
  const second = await server!.inject({ method: 'POST', url: '/api/models/connections/fake-oauth-b/login', payload: { type: 'oauth' } });
  expect(second.statusCode).toBe(409);
  expect(second.json().error).toBe('已有一个授权正在进行');
  const status = (await server!.inject('/api/models')).json();
  expect(status.login).toMatchObject({ status: 'pending', host: 'login.example.test' });
  const cancelled = await server!.inject({ method: 'POST', url: '/api/models/connections/fake-oauth-a/login/cancel' });
  expect(cancelled.statusCode).toBe(200);
  const retry = await server!.inject({ method: 'POST', url: '/api/models/connections/fake-oauth-b/login', payload: { type: 'oauth' } });
  expect(retry.statusCode).toBe(200);
});

test('login callback and cancel for another provider are rejected without touching the pending login', async () => {
  await open([oauthProvider('fake-oauth-a'), oauthProvider('fake-oauth-b')]);
  await server!.inject({ method: 'POST', url: '/api/models/connections/fake-oauth-a/login', payload: { type: 'oauth' } });
  const other = '/api/models/connections/fake-oauth-b/login';
  const callback = await server!.inject({ method: 'POST', url: `${other}/callback`, payload: { callbackUrl: 'http://x' } });
  const cancel = await server!.inject({ method: 'POST', url: `${other}/cancel` });
  for (const response of [callback, cancel]) {
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('没有该模型服务的进行中授权');
  }
  expect((await server!.inject('/api/models')).json().login).toMatchObject({ status: 'pending', providerId: 'fake-oauth-a' });
});

test('a blank api key is rejected and a padded key is stored trimmed', async () => {
  await open([keyProvider('fake-key')]);
  const blank = await saveKey('fake-key', ' \t ');
  expect(blank.statusCode).toBe(400);
  expect((await listConnections()).find(c => c.providerId === 'fake-key')?.status).toBe('disconnected');
  expect((await saveKey('fake-key', `  ${SECRET}\n`)).statusCode).toBe(200);
  const stored = JSON.parse(await readFile(join(dir, 'credentials.json'), 'utf8'));
  expect(stored['fake-key'].key).toBe(SECRET);
});

test('api key is saved through Pi and never echoed or stored in product data', async () => {
  await open([keyProvider('fake-key')]);
  const saved = await saveKey('fake-key', SECRET);
  expect(saved.statusCode).toBe(200);
  const listing = await server!.inject('/api/models');
  const events = JSON.stringify(app!.store.eventsAfter(0));
  const product = await readFile(join(dir, 'product.sqlite'));
  const credentials = await readFile(join(dir, 'credentials.json'), 'utf8');
  expect(saved.body).not.toContain(SECRET);
  expect(listing.body).not.toContain(SECRET);
  expect(events).not.toContain(SECRET);
  expect(product.includes(Buffer.from(SECRET))).toBe(false);
  expect(credentials).toContain(SECRET);
  expect(app!.router.preview().fast?.providerId).toBe('fake-key');
});

test('a failed api key save returns a fixed message without the key or the provider error', async () => {
  await open([keyProvider('fake-bad', 'upstream rejected')]);
  const failed = await saveKey('fake-bad', SECRET);
  expect(failed.statusCode).toBe(400);
  expect(failed.json().error).toBe('API key 未保存，请检查后重试');
  expect(failed.body).not.toContain(SECRET);
  expect(failed.body).not.toContain('upstream rejected');
  expect((await listConnections()).find(c => c.providerId === 'fake-bad')?.status).toBe('disconnected');
});

test('saving a key clears needs_reauth for that provider', async () => {
  await open([keyProvider('fake-key')]);
  app!.health.markNeedsReauth('fake-key', new Date());
  expect(app!.health.needsReauth('fake-key')).toBe(true);
  expect((await saveKey('fake-key', SECRET)).statusCode).toBe(200);
  expect(app!.health.needsReauth('fake-key')).toBe(false);
});

test('disconnect removes credentials, health and routing preview', async () => {
  await open([keyProvider('fake-key')]);
  await saveKey('fake-key', SECRET);
  app!.health.markNeedsReauth('fake-key', new Date());
  const removed = await server!.inject({ method: 'DELETE', url: '/api/models/connections/fake-key' });
  expect(removed.statusCode).toBe(200);
  expect(await readFile(join(dir, 'credentials.json'), 'utf8')).not.toContain(SECRET);
  expect(app!.health.needsReauth('fake-key')).toBe(false);
  expect(app!.router.preview().fast).toBeUndefined();
  expect((await listConnections()).find(c => c.providerId === 'fake-key')?.status).toBe('disconnected');
});

test('existing openai oauth credential shows as connected after upgrade', async () => {
  const credential = { openai: { type: 'oauth', refresh: 'r', access: 'a', expires: Date.now() + OAUTH_EXPIRES_MS } };
  await writeFile(join(dir, 'credentials.json'), JSON.stringify(credential), { mode: 0o600 });
  await open();
  const openai = (await listConnections()).find(c => c.providerId === 'openai');
  expect(openai).toMatchObject({ status: 'connected', connectedType: 'oauth' });
  expect((await server!.inject('/api/status')).json().mode).toBe('live');
});

test('a connected provider with needs_reauth is reported as needs_reauth', async () => {
  await open([keyProvider('fake-key')]);
  await saveKey('fake-key', SECRET);
  app!.health.markNeedsReauth('fake-key', new Date());
  expect((await listConnections()).find(c => c.providerId === 'fake-key')?.status).toBe('needs_reauth');
});

test('status mode becomes unavailable when no connected provider can be routed', async () => {
  await open([keyProvider('fake-key')]);
  await saveKey('fake-key', SECRET);
  expect((await server!.inject('/api/status')).json().mode).toBe('live');
  app!.health.markNeedsReauth('fake-key', new Date());
  expect((await server!.inject('/api/status')).json().mode).toBe('unavailable');
});

test('the host boots with an unreadable credentials file and reports the catalog error', async () => {
  await writeFile(join(dir, 'credentials.json'), 'not json{', { mode: 0o600 });
  await open([keyProvider('fake-key')]);
  const models = await server!.inject('/api/models');
  expect(models.statusCode).toBe(200);
  expect(models.json().catalogError).toBe(CATALOG_ERROR);
  expect(models.json().routing).toEqual({});
  expect((await server!.inject('/api/status')).json().mode).toBe('unavailable');
});

test('a catalog refresh failure after saving a key keeps the save and reports the error', async () => {
  let broken = false;
  const flaky = keyProvider('fake-flaky');
  const failing: Provider = {
    ...flaky,
    auth: {
      apiKey: {
        ...flaky.auth.apiKey!,
        resolve: async () => {
          if (broken) throw new Error('catalog check failed');
          return undefined;
        },
      },
    },
  };
  await open([failing]);
  broken = true;
  const saved = await saveKey('fake-flaky', SECRET);
  expect(saved.statusCode).toBe(200);
  expect(saved.json().catalogError).toBe(CATALOG_ERROR);
  expect(saved.body).not.toContain(SECRET);
  broken = false;
  const recovered = await server!.inject({ method: 'DELETE', url: '/api/models/connections/fake-flaky' });
  expect(recovered.json().catalogError).toBeUndefined();
});

test('status mode is unconfigured until a provider is connected', async () => {
  await open();
  expect((await server!.inject('/api/status')).json().mode).toBe('unconfigured');
});
