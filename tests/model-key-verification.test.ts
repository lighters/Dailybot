import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createProvider, ModelsError, type Provider } from '@earendil-works/pi-ai';
import * as openaiCompletions from '@earendil-works/pi-ai/api/openai-completions';
import { createHttpServer } from '../src/api/routes.js';
import { openApplication } from '../src/app/bootstrap.js';
import { AppError } from '../src/contracts/domain.js';
import { ModelService } from '../src/models/service.js';
import { ApiKeyVerificationError } from '../src/models/key-verification.js';
import { RequestBudget } from '../src/runtime/budget.js';
import { ProductStore } from '../src/storage/product-store.js';
import { createVerificationProvider } from './fixtures/model-key-provider.js';

const persistenceHooks = vi.hoisted(() => ({
  afterWrite: undefined as undefined | ((path: string) => Promise<void>),
  afterRename: undefined as undefined | ((path: string, destination: string) => Promise<void>),
}));

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      await fs.writeFile(...args);
      await persistenceHooks.afterWrite?.(String(args[0]));
    },
    rename: async (...args: Parameters<typeof fs.rename>) => {
      await fs.rename(...args);
      await persistenceHooks.afterRename?.(String(args[0]), String(args[1]));
    },
  };
});

let dir: string;
let store: ProductStore;
let service: ModelService;

beforeEach(async () => {
  persistenceHooks.afterWrite = undefined;
  persistenceHooks.afterRename = undefined;
  dir = await mkdtemp(join(tmpdir(), 'dailybot-key-verification-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
});

afterEach(async () => {
  vi.useRealTimers();
  await service?.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function open(provider: Provider) {
  service = new ModelService(dir, store, new RequestBudget(store), [provider]);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

for (const phase of ['before-rename', 'after-rename'] as const) {
  for (const action of ['close', 'abort', 'replace'] as const) {
    test(`${action} at ${phase} settles the credential commit accurately and cleans its temporary file`, async () => {
      const fixture = createVerificationProvider();
      open(fixture.provider);
      await service.saveApiKey(fixture.provider.id, 'synthetic-old');
      service.health.markNeedsReauth(fixture.provider.id, new Date());
      const health = service.health.snapshot();
      const entered = deferred<void>();
      const release = deferred<void>();
      let blocked = false;
      const barrier = async () => {
        if (blocked) return;
        blocked = true;
        entered.resolve();
        await release.promise;
      };
      const commits: string[] = [];
      if (phase === 'before-rename') persistenceHooks.afterWrite = barrier;
      persistenceHooks.afterRename = async (_path, destination) => {
        const data = JSON.parse(await readFile(destination, 'utf8'));
        commits.push(data[fixture.provider.id].key);
        if (phase === 'after-rename') await barrier();
      };
      const controller = new AbortController();
      const saving = service.saveApiKey(fixture.provider.id, 'synthetic-candidate', {
        verify: true, signal: controller.signal,
      });
      const outcome = saving.then(() => 'saved', () => 'rejected');
      let closing: Promise<void> | undefined;
      let replacement: ReturnType<ModelService['saveApiKey']> | undefined;
      let closeFinished = false;
      try {
        await entered.promise;
        expect(await readFile(join(dir, 'credentials.json'), 'utf8'))
          .toContain(phase === 'before-rename' ? 'synthetic-old' : 'synthetic-candidate');
        if (action === 'close') {
          closing = service.close().then(() => { closeFinished = true; });
          await new Promise<void>(resolve => setImmediate(resolve));
          expect(closeFinished).toBe(false);
        } else if (action === 'abort') controller.abort();
        else replacement = service.saveApiKey(fixture.provider.id, 'synthetic-new', { verify: true });
      } finally {
        release.resolve();
        await closing;
      }
      await replacement;
      expect(await outcome).toBe(phase === 'before-rename' ? 'rejected' : 'saved');
      const expectedCommits = phase === 'before-rename' ? [] : ['synthetic-candidate'];
      if (action === 'replace') expectedCommits.push('synthetic-new');
      expect(commits).toEqual(expectedCommits);
      const credential = await service.credentials.read(fixture.provider.id);
      const expectedKey = action === 'replace' ? 'synthetic-new'
        : phase === 'before-rename' ? 'synthetic-old' : 'synthetic-candidate';
      expect(credential).toMatchObject({ key: expectedKey });
      if (phase === 'before-rename' && action !== 'replace') expect(service.health.snapshot()).toEqual(health);
      expect((await readdir(dir)).filter(path => path.endsWith('.tmp'))).toEqual([]);
    });
  }
}

test('a committed older key cannot clear health owned by a newer verification', async () => {
  const newerEntered = deferred<void>();
  const newerReply = deferred<{ status: number }>();
  const fixture = createVerificationProvider({
    respond: request => {
      if (request.key !== 'synthetic-new') return { status: 200 };
      newerEntered.resolve();
      return newerReply.promise;
    },
  });
  open(fixture.provider);
  await service.saveApiKey(fixture.provider.id, 'synthetic-old');
  const committed = deferred<void>();
  const release = deferred<void>();
  persistenceHooks.afterRename = async () => {
    committed.resolve();
    await release.promise;
  };
  const older = service.saveApiKey(fixture.provider.id, 'synthetic-candidate', { verify: true });
  await committed.promise;
  const newer = service.saveApiKey(fixture.provider.id, 'synthetic-new', { verify: true });
  const rejected = expect(newer).rejects.toBeInstanceOf(ApiKeyVerificationError);
  try {
    await newerEntered.promise;
    service.health.markNeedsReauth(fixture.provider.id, new Date('2026-10-28T00:00:00Z'));
    const health = service.health.snapshot();
    release.resolve();
    await older;
    expect(service.health.snapshot()).toEqual(health);
    newerReply.resolve({ status: 401 });
    await rejected;
    expect(service.health.snapshot()).toEqual(health);
    expect(await service.credentials.read(fixture.provider.id)).toMatchObject({ key: 'synthetic-candidate' });
  } finally {
    release.resolve();
    newerReply.resolve({ status: 401 });
    await Promise.allSettled([older, newer]);
  }
});

for (const phase of ['before-rename', 'after-rename'] as const) {
  test(`HTTP socket abort at ${phase} preserves the actual credential commit result`, async () => {
    const fixture = createVerificationProvider();
    const appDir = join(dir, 'http-abort');
    const app = await openApplication({ dataDir: appDir, testProviders: [fixture.provider] });
    const server = await createHttpServer(app);
    const socketClosed = deferred<void>();
    server.addHook('onRequest', (request, reply, done) => {
      if (request.url.endsWith('/api-key')) reply.raw.once('close', () => socketClosed.resolve());
      done();
    });
    const entered = deferred<void>();
    const release = deferred<void>();
    let client: ReturnType<typeof httpRequest> | undefined;
    try {
      await app.models.saveApiKey(fixture.provider.id, 'synthetic-old');
      app.models.health.markNeedsReauth(fixture.provider.id, new Date());
      const barrier = async () => {
        entered.resolve();
        await release.promise;
      };
      if (phase === 'before-rename') persistenceHooks.afterWrite = barrier;
      else persistenceHooks.afterRename = barrier;
      const address = await server.listen({ host: '127.0.0.1', port: 0 });
      client = httpRequest(new URL(`/api/models/connections/${fixture.provider.id}/api-key`, address), {
        method: 'POST', headers: { 'content-type': 'application/json' },
      });
      const clientClosed = new Promise<string | undefined>(resolve => {
        client!.once('error', error => resolve((error as NodeJS.ErrnoException).code));
      });
      client.end(JSON.stringify({ key: 'synthetic-candidate', verify: true }));
      await entered.promise;
      client.destroy();
      expect(await clientClosed).toBe('ECONNRESET');
      await socketClosed.promise;
      release.resolve();
      await app.models.close();
      expect(await app.models.credentials.read(fixture.provider.id)).toMatchObject({
        key: phase === 'before-rename' ? 'synthetic-old' : 'synthetic-candidate',
      });
      expect(app.models.health.needsReauth(fixture.provider.id)).toBe(phase === 'before-rename');
      expect((await readdir(appDir)).filter(path => path.endsWith('.tmp'))).toEqual([]);
    } finally {
      release.resolve();
      client?.destroy();
      await server.close();
      await app.close();
    }
  });
}

for (const [key, kind, status] of [
  ['synthetic-invalid-401', 'auth', 401],
  ['synthetic-invalid-403', 'auth', 403],
  ['synthetic-quota', 'quota', 429],
  ['synthetic-quota-402', 'quota', 402],
  ['synthetic-network', 'network', undefined],
] as const) {
  for (const connected of [false, true]) {
    test(`${key} preserves ${connected ? 'the old key, health and routing' : 'the disconnected state'}`, async () => {
      const fixture = createVerificationProvider();
      open(fixture.provider);
      if (connected) await service.saveApiKey(fixture.provider.id, 'synthetic-old');
      service.health.recordFailure(fixture.provider.id, 'verification-mini', 'auth', new Date());
      const health = service.health.snapshot();
      const routing = service.router.preview();
      const oldFile = await readFile(join(dir, 'credentials.json'), 'utf8').catch(() => undefined);
      await expect(service.saveApiKey(fixture.provider.id, key, { verify: true })).rejects.toMatchObject({
        name: 'ApiKeyVerificationError', kind, upstreamStatus: status,
      });
      const newFile = await readFile(join(dir, 'credentials.json'), 'utf8').catch(() => undefined);
      expect(newFile).toBe(oldFile);
      expect(service.health.snapshot()).toEqual(health);
      expect(service.router.preview()).toEqual(routing);
      expect((await service.connections()).find(item => item.providerId === fixture.provider.id)?.status)
        .toBe(connected ? 'needs_reauth' : 'disconnected');
      expect(store.liveCalls()).toBe(0);
    });
  }
}

test('verification keeps the candidate in memory and only saves after success without task budget use', async () => {
  const entered = deferred<void>();
  const reply = deferred<{ status: number }>();
  const fixture = createVerificationProvider({ respond: () => { entered.resolve(); return reply.promise; } });
  open(fixture.provider);
  await service.saveApiKey(fixture.provider.id, 'synthetic-old');
  service.health.markNeedsReauth(fixture.provider.id, new Date());
  const save = service.saveApiKey(fixture.provider.id, '  synthetic-new  ', { verify: true });
  await entered.promise;
  const during = await readFile(join(dir, 'credentials.json'), 'utf8');
  expect(during).toContain('synthetic-old');
  expect(during).not.toContain('synthetic-new');
  expect(service.health.needsReauth(fixture.provider.id)).toBe(true);
  expect(fixture.requests).toHaveLength(1);
  expect(fixture.requests[0].options).toMatchObject({ maxRetries: 0, cacheRetention: 'none' });
  expect(fixture.requests[0].options?.maxTokens).toBeLessThanOrEqual(32);
  expect(fixture.requests[0].options?.timeoutMs).toBeLessThanOrEqual(15_000);
  expect(fixture.requests[0].context.messages).toHaveLength(1);
  expect(fixture.requests[0].context.messages.some(message => message.role === 'system')).toBe(false);
  reply.resolve({ status: 200 });
  const result = await save;
  expect(await service.credentials.read(fixture.provider.id)).toEqual({ type: 'api_key', key: 'synthetic-new' });
  expect(service.health.needsReauth(fixture.provider.id)).toBe(false);
  expect(result.routing.fast?.providerId).toBe(fixture.provider.id);
  expect(result.liveUsed).toBe(0);
  expect(result.lifetimeLiveUsed).toBe(0);
  expect(store.db.prepare('SELECT COUNT(*) AS n FROM calls').get()).toEqual({ n: 0 });
  expect(JSON.stringify(result)).not.toContain('synthetic-new');
});

test('omitting verify preserves the old API without sending a verification request', async () => {
  const fixture = createVerificationProvider();
  open(fixture.provider);
  await service.saveApiKey(fixture.provider.id, 'synthetic-legacy');
  expect(fixture.requests).toEqual([]);
  expect(await service.credentials.read(fixture.provider.id)).toEqual({ type: 'api_key', key: 'synthetic-legacy' });
});

for (const action of ['disconnect', 'replace', 'verify-replace', 'oauth', 'close', 'abort'] as const) {
  test(`${action} aborts an older verification and a late success cannot write back`, async () => {
    const entered = deferred<void>();
    const reply = deferred<{ status: number }>();
    const fixture = createVerificationProvider({
      respond: request => {
        if (request.key !== 'synthetic-late') return { status: 200 };
        entered.resolve();
        return reply.promise;
      },
    });
    open(fixture.provider);
    await service.saveApiKey(fixture.provider.id, 'synthetic-old');
    const controller = new AbortController();
    const pending = service.saveApiKey(fixture.provider.id, 'synthetic-late', { verify: true, signal: controller.signal });
    const rejected = expect(pending).rejects.toBeInstanceOf(AppError);
    await entered.promise;
    if (action === 'disconnect') await service.disconnect(fixture.provider.id);
    if (action === 'replace') await service.saveApiKey(fixture.provider.id, 'synthetic-new');
    if (action === 'verify-replace') await service.saveApiKey(fixture.provider.id, 'synthetic-new', { verify: true });
    if (action === 'oauth') await service.beginLogin(fixture.provider.id);
    if (action === 'close') await service.close();
    if (action === 'abort') controller.abort();
    expect(fixture.requests[0].options?.signal?.aborted).toBe(true);
    reply.resolve({ status: 200 });
    await rejected;
    if (action === 'oauth') {
      await vi.waitFor(async () => {
        expect((await service.status()).login.status).toBe('connected');
      });
    }
    const credential = await service.credentials.read(fixture.provider.id);
    if (action === 'disconnect') expect(credential).toBeUndefined();
    else if (action === 'replace' || action === 'verify-replace') expect(credential).toMatchObject({ key: 'synthetic-new' });
    else if (action === 'oauth') expect(credential).toMatchObject({ type: 'oauth' });
    else expect(credential).toMatchObject({ key: 'synthetic-old' });
    expect(await readFile(join(dir, 'credentials.json'), 'utf8')).not.toContain('synthetic-late');
  });
}

test('untrusted upstream wording cannot choose an error kind or leak the candidate', async () => {
  const fixture = createVerificationProvider({
    respond: request => ({ status: 400, message: `401 invalid api key quota exceeded ${request.key}` }),
  });
  open(fixture.provider);
  const error = await service.saveApiKey(fixture.provider.id, 'synthetic-secret', { verify: true }).catch(value => value);
  expect(error).toBeInstanceOf(ApiKeyVerificationError);
  expect(error).toMatchObject({ name: 'ApiKeyVerificationError', kind: 'other', upstreamStatus: 400 });
  expect(error.message).toMatch(/[\u4e00-\u9fff]/u);
  expect(error.message).not.toContain('synthetic-secret');
  expect(error.cause).toBeUndefined();
});


test('verification times out even when a provider ignores abort and keeps the old credential', async () => {
  const entered = deferred<void>();
  const reply = deferred<{ status: number }>();
  const fixture = createVerificationProvider({ respond: () => { entered.resolve(); return reply.promise; } });
  open(fixture.provider);
  await service.saveApiKey(fixture.provider.id, 'synthetic-old');
  vi.useFakeTimers();
  const pending = service.saveApiKey(fixture.provider.id, 'synthetic-timeout', { verify: true });
  const rejected = expect(pending).rejects.toMatchObject({ name: 'ApiKeyVerificationError', kind: 'network' });
  await entered.promise;
  await vi.advanceTimersByTimeAsync(15_000);
  await rejected;
  vi.useRealTimers();
  expect(fixture.requests[0].options?.signal?.aborted).toBe(true);
  expect(await service.credentials.read(fixture.provider.id)).toMatchObject({ key: 'synthetic-old' });
  reply.resolve({ status: 200 });
}, 20_000);

for (const network of [false, true]) {
  test(`Pi auth errors${network ? ' caused by transport failures' : ''} receive a safe kind`, async () => {
    const fixture = createVerificationProvider();
    const provider: Provider = {
      ...fixture.provider,
      auth: {
        apiKey: {
          ...fixture.provider.auth.apiKey!,
          login: async () => {
            const cause = network ? Object.assign(new Error('private upstream'), { code: 'ECONNRESET' }) : undefined;
            throw new ModelsError('auth', 'synthetic-secret upstream', { cause });
          },
        },
      },
    };
    open(provider);
    const error = await service.saveApiKey(provider.id, 'synthetic-secret', { verify: true }).catch(value => value);
    expect(error).toBeInstanceOf(ApiKeyVerificationError);
    expect(error.kind).toBe(network ? 'network' : 'auth');
    expect(error.message).not.toContain('synthetic-secret');
    expect(error.cause).toBeUndefined();
    expect(await service.credentials.read(provider.id)).toBeUndefined();
  });
}

test('a key verification queued for persistence rechecks its generation after disconnect', async () => {
  const fixture = createVerificationProvider();
  open(fixture.provider);
  await service.saveApiKey(fixture.provider.id, 'synthetic-old');
  const entered = deferred<void>();
  const release = deferred<void>();
  const barrier = service.credentials.modify('queue-barrier', async () => {
    entered.resolve();
    await release.promise;
    return undefined;
  });
  await entered.promise;
  const writes = vi.spyOn(service.credentials, 'modify');
  const pending = service.saveApiKey(fixture.provider.id, 'synthetic-late', { verify: true });
  const rejected = expect(pending).rejects.toBeInstanceOf(ApiKeyVerificationError);
  await vi.waitFor(() => expect(writes).toHaveBeenCalledWith(
    fixture.provider.id, expect.any(Function), expect.any(Object),
  ));
  const disconnected = service.disconnect(fixture.provider.id);
  release.resolve();
  await barrier;
  await disconnected;
  await rejected;
  expect(await service.credentials.read(fixture.provider.id)).toBeUndefined();
  expect(service.router.preview()).toEqual({});
});

test('a late OAuth login cannot replace a newer verified key', async () => {
  const fixture = createVerificationProvider();
  const entered = deferred<void>();
  const release = deferred<void>();
  const provider: Provider = {
    ...fixture.provider,
    auth: {
      ...fixture.provider.auth,
      oauth: {
        ...fixture.provider.auth.oauth!,
        login: async () => {
          entered.resolve();
          await release.promise;
          return { type: 'oauth', refresh: 'synthetic-r', access: 'synthetic-a', expires: Date.now() + 60_000 };
        },
      },
    },
  };
  open(provider);
  await service.beginLogin(provider.id);
  await entered.promise;
  await service.saveApiKey(provider.id, 'synthetic-new', { verify: true });
  release.resolve();
  await service.close();
  expect(await service.credentials.read(provider.id)).toEqual({ type: 'api_key', key: 'synthetic-new' });
});

for (const output of ['empty', 'thinking', 'tool-call', 'text-and-tool-call'] as const) {
  test(`${output} without a completed text answer does not validate a candidate key`, async () => {
    const toolCall = { type: 'toolCall' as const, id: 'synthetic-call', name: 'synthetic-tool', arguments: {} };
    const content = output === 'thinking' ? [{ type: 'thinking' as const, thinking: 'synthetic reasoning' }]
      : output === 'tool-call' ? [toolCall]
      : output === 'text-and-tool-call' ? [{ type: 'text' as const, text: 'OK' }, toolCall] : [];
    const fixture = createVerificationProvider({ respond: () => ({ status: 200, stopReason: 'length', content }) });
    const provider: Provider = {
      ...fixture.provider,
      getModels: () => fixture.provider.getModels().map(model => ({ ...model, reasoning: true })),
    };
    open(provider);
    await service.saveApiKey(provider.id, 'synthetic-old');
    await expect(service.saveApiKey(provider.id, 'synthetic-candidate', { verify: true }))
      .rejects.toMatchObject({ kind: 'other' });
    expect(await service.credentials.read(provider.id)).toMatchObject({ key: 'synthetic-old' });
    expect(store.liveCalls()).toBe(0);
  });
}

test('verification prefers a non-reasoning model over a cheaper thinking-only model', async () => {
  const fixture = createVerificationProvider();
  const model = fixture.provider.getModels()[0];
  const provider: Provider = {
    ...fixture.provider,
    getModels: () => [
      { ...model, id: 'thinking-only', reasoning: true, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
      { ...model, id: 'plain-answer', reasoning: false },
    ],
  };
  open(provider);
  await service.saveApiKey(provider.id, 'synthetic-candidate', { verify: true });
  expect(fixture.requests[0].modelId).toBe('plain-answer');
});

for (const connected of [false, true]) {
  test(`HTTP verify failures preserve ${connected ? 'the old key' : 'disconnection'} and expose safe kind/status`, async () => {
    const fixture = createVerificationProvider();
    const app = await openApplication({ dataDir: join(dir, 'http'), testProviders: [fixture.provider] });
    const server = await createHttpServer(app);
    const url = `/api/models/connections/${fixture.provider.id}/api-key`;
    try {
      if (connected) {
        const saved = await server.inject({ method: 'POST', url, payload: { key: 'synthetic-old' } });
        expect(saved.statusCode).toBe(200);
      }
      app.models.health.markNeedsReauth(fixture.provider.id, new Date());
      const health = app.models.health.snapshot();
      const routing = app.models.router.preview();
      for (const [key, kind, status] of [
        ['synthetic-invalid-401', 'auth', 401],
        ['synthetic-invalid-403', 'auth', 403],
        ['synthetic-quota-402', 'quota', 402],
        ['synthetic-quota', 'quota', 429],
        ['synthetic-network', 'network', undefined],
      ] as const) {
        const failed = await server.inject({ method: 'POST', url, payload: { key, verify: true } });
        expect(failed.statusCode).toBe(400);
        const body = failed.json();
        expect(body).toMatchObject({ kind });
        expect(body.status).toBe(status);
        expect(body.error).toMatch(/[\u4e00-\u9fff]/u);
        expect(failed.body).not.toContain(key);
        expect(failed.body).not.toContain('Rejected');
        expect(Object.keys(body).sort()).toEqual(status === undefined ? ['error', 'kind'] : ['error', 'kind', 'status']);
        const credential = await app.models.credentials.read(fixture.provider.id);
        if (connected) expect(credential).toMatchObject({ key: 'synthetic-old' });
        else expect(credential).toBeUndefined();
        expect(app.models.health.snapshot()).toEqual(health);
        expect(app.models.router.preview()).toEqual(routing);
      }
      expect(app.store.liveCalls()).toBe(0);
    } finally {
      await server.close();
      await app.close();
    }
  });
}

for (const status of [200, 401, 402, 403, 429, 503, 'network'] as const) {
  test(`the native Pi HTTP adapter verifies ${status} with one bounded request and no task reservation`, async () => {
    let count = 0;
    let payload: Record<string, unknown> | undefined;
    const server = createServer(async (request, response) => {
      count++;
      let body = '';
      for await (const chunk of request) body += chunk.toString();
      payload = JSON.parse(body);
      if (status === 'network') {
        response.destroy();
        return;
      }
      if (status !== 200) {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'synthetic-secret invalid auth quota text' } }));
        return;
      }
      response.writeHead(status, { 'content-type': 'text/event-stream' });
      response.end([
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'OK' }, finish_reason: null }] })}`,
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}`,
        'data: [DONE]',
        '',
      ].join('\n\n'));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const fixture = createVerificationProvider();
      const provider = createProvider({
        id: fixture.provider.id,
        auth: fixture.provider.auth,
        models: fixture.provider.getModels().map(model => ({
          ...model,
          api: 'openai-completions' as const,
          baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
        })),
        api: openaiCompletions,
      });
      open(provider);
      const saving = service.saveApiKey(provider.id, 'synthetic-secret', { verify: true });
      if (status === 200) {
        await saving;
        expect(await service.credentials.read(provider.id)).toMatchObject({ key: 'synthetic-secret' });
      } else {
        const kind = status === 401 || status === 403 ? 'auth'
          : status === 402 || status === 429 ? 'quota' : status === 'network' ? 'network' : 'other';
        await expect(saving).rejects.toMatchObject({ kind, upstreamStatus: status === 'network' ? undefined : status });
        expect(await service.credentials.read(provider.id)).toBeUndefined();
      }
      expect(count).toBe(1);
      expect(payload?.max_completion_tokens).toBeLessThanOrEqual(32);
      expect(payload?.messages).toEqual([{ role: 'user', content: 'Reply OK.' }]);
      expect(store.liveCalls()).toBe(0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
}
