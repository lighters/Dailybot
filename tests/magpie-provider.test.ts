import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { createModels, InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { AppError } from '../src/contracts/domain.js';
import {
  DEFAULT_MAGPIE_BASE_URL, MAGPIE_PROVIDER_ID, magpieProvider, parseMagpieBaseUrl, verifyMagpieConnection,
} from '../src/models/magpie.js';

const servers: Server[] = [];
const requests: { url: string; auth?: string; ua?: string; body: string }[] = [];
let catalog: unknown = { data: [{ id: 'vendor/chat', display_name: 'Chat' }, { id: 'group' }] };
let hello: unknown = { name: 'magpie' };
let status = 200;
let redirect: string | undefined;
let stall = false;

async function fake(handler?: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    requests.push({ url: req.url!, auth: req.headers.authorization, ua: req.headers['user-agent'], body });
    if (handler) return handler(req, res);
    if (stall) return;
    res.writeHead(status, { 'content-type': 'application/json', ...(redirect ? { location: redirect } : {}) });
    res.end(JSON.stringify(req.url === '/api/hello' ? hello : catalog));
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    if (!server.listening) continue;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  requests.length = 0;
  catalog = { data: [{ id: 'vendor/chat', display_name: 'Chat' }, { id: 'group' }] };
  hello = { name: 'magpie' };
  status = 200;
  redirect = undefined;
  stall = false;
});

test('normalizes only literal http loopback roots and v1 with legal ports', () => {
  expect(MAGPIE_PROVIDER_ID).toBe('magpie');
  expect(DEFAULT_MAGPIE_BASE_URL).toBe('http://127.0.0.1:3425/v1');
  expect(parseMagpieBaseUrl(' http://localhost:3426/ ')).toBe('http://localhost:3426/v1');
  expect(parseMagpieBaseUrl('http://127.0.0.1/v1')).toBe('http://127.0.0.1/v1');
  for (const raw of [
    'https://localhost:3425', 'http://example.com', 'http://127.1', 'http://2130706433', 'http://[::1]',
    'http://localhost:0', 'http://localhost:65536', 'http://localhost:abc', 'http://u:p@localhost',
    'http://localhost/v2', 'http://localhost/a/../v1', 'http://localhost/v1?q=x', 'http://localhost/#x',
  ]) expect(() => parseMagpieBaseUrl(raw), raw).toThrow(AppError);
});

test('verifies identity and directory only, trims auth and uses direct transport with Dailybot UA', async () => {
  const base = await fake();
  const credential = await verifyMagpieConnection(base, ' key-test ', new AbortController().signal);
  expect(credential).toEqual({ type: 'api_key', key: 'key-test', env: { MAGPIE_BASE_URL: base } });
  expect(requests.map(request => request.url)).toEqual(['/api/hello', '/v1/models']);
  expect(requests.every(request => request.auth === 'Bearer key-test' && request.ua === 'Dailybot/1.0')).toBe(true);
  expect(await verifyMagpieConnection(base, ' ', new AbortController().signal)).toMatchObject({ key: 'magpie-dailybot' });
});

test('rejects wrong identity, empty/invalid/oversized directories and redacts upstream errors', async () => {
  const base = await fake();
  hello = { name: 'other' };
  await expect(verifyMagpieConnection(base, 'secret', AbortSignal.timeout(2000))).rejects.toThrow(AppError);
  hello = { name: 'magpie' };
  for (const data of [[], [{ id: 1 }], Array.from({ length: 1001 }, () => ({ id: 'chat' }))]) {
    catalog = { data };
    await expect(verifyMagpieConnection(base, 'secret', AbortSignal.timeout(2000))).rejects.toThrow(AppError);
  }
  catalog = { data: [{ id: 'x'.repeat(1024 * 1024) }] };
  await expect(verifyMagpieConnection(base, 'secret', AbortSignal.timeout(2000))).rejects.toThrow(AppError);
  for (const code of [401, 403, 500]) {
    status = code;
    hello = { error: 'secret private response' };
    await expect(verifyMagpieConnection(base, 'secret', AbortSignal.timeout(2000))).rejects.toThrow(/^Magpie.*[\u4e00-\u9fff]/u);
  }
});

test('does not follow redirects and cancellation closes the pending request', async () => {
  const target = await fake();
  const base = await fake();
  status = 302;
  redirect = target;
  await expect(verifyMagpieConnection(base, 'secret', AbortSignal.timeout(2000))).rejects.toThrow(AppError);
  expect(requests).toHaveLength(1);
  status = 200;
  stall = true;
  await expect(verifyMagpieConnection(base, 'secret', AbortSignal.timeout(30))).rejects.toThrow(AppError);
});

async function collection(base: string) {
  const credentials = new InMemoryCredentialStore();
  await credentials.modify('magpie', async () => verifyMagpieConnection(base, 'test-key', AbortSignal.timeout(2000)));
  const models = createModels({ credentials, authContext: {
    env: async () => { throw new Error('ambient env forbidden'); },
    fileExists: async () => { throw new Error('ambient files forbidden'); },
  } });
  models.setProvider(magpieProvider());
  return { models, credentials };
}

test('dynamic refresh validates metadata, excludes non-chat and preserves exact ids and conservative limits', async () => {
  const base = await fake();
  catalog = { data: [
    { id: 'vendor/chat', display_name: 'Chat', reasoning: true, context_window: 64000, max_output_tokens: 8000,
      modalities: ['text', 'image'], tool_call: true },
    { id: 'group' }, { id: 'no-tools', tool_call: false }, { id: 'embedding', modalities: ['embedding'] },
  ] };
  const { models } = await collection(base);
  const result = await models.refresh({ providers: ['magpie'], allowNetwork: true, force: true });
  expect(result.errors.size).toBe(0);
  expect(models.getModels('magpie').map(model => model.id)).toEqual(['vendor/chat', 'group']);
  expect(models.getModel('magpie', 'vendor/chat')).toMatchObject({
    name: 'Chat', reasoning: true, contextWindow: 64000, maxTokens: 8000, input: ['text', 'image'],
  });
  expect(models.getModel('magpie', 'group')).toMatchObject({ reasoning: false, contextWindow: 32768, maxTokens: 4096 });
});

test('gateway per-token pricing is converted to Pi per-million rates instead of discarded', async () => {
  const base = await fake();
  catalog = { data: [{
    id: 'cursor/claude-fable-5-1@1m', reasoning: true,
    pricing: { prompt: '0.000005', completion: '0.000025' },
  }] };
  const { models } = await collection(base);
  await models.refresh({ force: true });
  expect(models.getModel('magpie', 'cursor/claude-fable-5-1@1m')?.cost).toMatchObject({ input: 5, output: 25 });
});

test('missing or malformed gateway pricing remains unknown while explicit zero stays known', async () => {
  const base = await fake();
  const invalid = [undefined, null, {}, { prompt: '0.000001' }, { prompt: '0', completion: '' },
    { prompt: '0', completion: 'NaN' }, { prompt: '0', completion: '-1' }, { prompt: '0', completion: true },
    { prompt: '0', completion: 'Infinity' }, { prompt: '0', completion: '1e-6' }];
  catalog = { data: [...invalid.map((pricing, index) => ({ id: `unknown/${index}`, pricing })),
    { id: 'known/free', pricing: { prompt: '0', completion: '0' } }] };
  const { models } = await collection(base);
  await models.refresh({ force: true });
  const { magpieOutputPrice } = await import('../src/models/magpie.js');
  for (const [index] of invalid.entries()) {
    expect(magpieOutputPrice(models.getModel('magpie', `unknown/${index}`)!)).toBeUndefined();
  }
  expect(magpieOutputPrice(models.getModel('magpie', 'known/free')!)).toBe(0);
  catalog = { data: [{ id: 'partial/expensive', pricing: { completion: '0.0001' } }] };
  await models.refresh({ force: true });
  expect(magpieOutputPrice(models.getModel('magpie', 'partial/expensive')!)).toBe(100);
});

test('retains directory on same-credential failure, clears it on change and disconnect', async () => {
  const base = await fake();
  const { models, credentials } = await collection(base);
  await models.refresh({ force: true });
  status = 500;
  expect((await models.refresh({ force: true })).errors.size).toBe(1);
  expect(await models.getAvailable('magpie')).toHaveLength(2);
  await credentials.modify('magpie', async current => ({ ...current, type: 'api_key', key: 'changed' }));
  expect(await models.getAvailable('magpie')).toHaveLength(0);
  const count = requests.length;
  const stale = await models.completeSimple(models.getModel('magpie', 'group')!, {
    messages: [{ role: 'user', content: 'Hi', timestamp: Date.now() }],
  });
  expect(stale.stopReason).toBe('error');
  expect(requests).toHaveLength(count);
  await models.refresh({ force: true });
  expect(models.getModels('magpie')).toHaveLength(0);
  await credentials.delete('magpie');
  await models.refresh({ force: true });
  expect(models.getModels('magpie')).toHaveLength(0);
});

test('Pi sends SSE tools to the current credential endpoint with exact model id', async () => {
  const first = await fake();
  const second = await fake((req, res) => {
    if (req.url !== '/v1/chat/completions') {
      res.end(JSON.stringify(req.url === '/api/hello' ? { name: 'magpie' } : catalog));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunks = [
      { choices: [{ index: 0, delta: { role: 'assistant', content: 'Hello', tool_calls: [
        { index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":' } },
      ] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"test"}' } }] },
        finish_reason: 'tool_calls' }] },
    ];
    for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  const { models, credentials } = await collection(first);
  await models.refresh({ force: true });
  const oldModel = models.getModel('magpie', 'vendor/chat')!;
  await credentials.modify('magpie', async () => ({ type: 'api_key', key: 'second-key', env: { MAGPIE_BASE_URL: second } }));
  await models.refresh({ force: true });
  const reply = await models.completeSimple(oldModel, { messages: [{ role: 'user', content: 'Hi', timestamp: Date.now() }] });
  expect(reply.stopReason).toBe('toolUse');
  expect(reply.content).toContainEqual({ type: 'toolCall', id: 'call_1', name: 'lookup', arguments: { q: 'test' } });
  const request = requests.find(entry => entry.url === '/v1/chat/completions')!;
  expect(request.auth).toBe('Bearer second-key');
  expect(request.ua).toBe('Dailybot/1.0');
  expect(JSON.parse(request.body).model).toBe('vendor/chat');
});

test('rejects malformed optional capability metadata instead of inventing capabilities', async () => {
  const base = await fake();
  for (const metadata of [
    { display_name: 1 }, { reasoning: 'true' }, { context_window: -1 }, { max_output_tokens: 1.5 },
    { modalities: 'text' }, { modalities: [1] }, { tool_call: 'false' },
  ]) {
    catalog = { data: [{ id: 'chat', ...metadata }] };
    await expect(verifyMagpieConnection(base, 'key', AbortSignal.timeout(2000))).rejects.toThrow(AppError);
  }
});

test('ambient credentials cannot enable Magpie and disconnect removes its directory', async () => {
  const models = createModels({ authContext: {
    env: async () => 'ambient-secret', fileExists: async () => true,
  } });
  models.setProvider(magpieProvider());
  expect(await models.getAuth('magpie')).toBeUndefined();
  expect((await models.refresh({ providers: ['magpie'], allowNetwork: true, force: true })).errors.size).toBe(0);
  expect(models.getModels('magpie')).toEqual([]);
  expect(await models.getAvailable('magpie')).toEqual([]);
});

test('connection timeout is bounded at ten seconds without a caller deadline', async () => {
  const base = await fake();
  stall = true;
  const started = Date.now();
  await expect(verifyMagpieConnection(base, 'key', new AbortController().signal)).rejects.toThrow(AppError);
  expect(Date.now() - started).toBeLessThan(12000);
});

test('rejects non-JSON responses without leaking their contents', async () => {
  const base = await fake((_req, res) => res.end('private-secret-invalid-json'));
  await expect(verifyMagpieConnection(base, 'key', AbortSignal.timeout(2000))).rejects.toThrow(
    'Magpie 连接失败，请检查本机服务与连接配置',
  );
});

test('changing endpoint cannot restore the previous endpoint directory after refresh failure', async () => {
  const first = await fake();
  const second = await fake((_req, res) => {
    res.writeHead(503);
    res.end('private-error');
  });
  const { models, credentials } = await collection(first);
  await models.refresh({ force: true });
  expect(models.getModels('magpie')).toHaveLength(2);
  await credentials.modify('magpie', async () => ({
    type: 'api_key', key: 'test-key', env: { MAGPIE_BASE_URL: second },
  }));
  expect(await models.getAvailable('magpie')).toHaveLength(0);
  expect((await models.refresh({ force: true })).errors.size).toBe(1);
  expect(models.getModels('magpie')).toHaveLength(0);
});
