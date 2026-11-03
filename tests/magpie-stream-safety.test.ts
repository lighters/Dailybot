import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import { afterEach, expect, test, vi } from 'vitest';
import { createModels, InMemoryCredentialStore, type AssistantMessageEventStream } from '@earendil-works/pi-ai';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { magpieProvider } from '../src/models/magpie.js';

const LONG_STREAM_MS = 13_000;
const LONG_TEST_TIMEOUT_MS = 20_000;
const ABORT_DEADLINE_MS = 2_000;
const fixtures: { server: Server; sockets: Set<Socket>; timers: Set<NodeJS.Timeout> }[] = [];
const controllers: AbortController[] = [];
const pending: Promise<unknown>[] = [];

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function promptly<T>(promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Active stream did not abort promptly')), ABORT_DEADLINE_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function chunk(res: ServerResponse, delta: object, finishReason: string | null = null) {
  res.write(`data: ${JSON.stringify({
    id: 'synthetic-stream', object: 'chat.completion.chunk', model: 'safety/chat',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`);
}

async function endpoint() {
  const received = signal();
  const closed = signal();
  const finished = signal();
  const sockets = new Set<Socket>();
  const timers = new Set<NodeJS.Timeout>();
  let response: ServerResponse | undefined;
  let startedAt = 0;
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* Consume the synthetic request before responding. */ }
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.url === '/api/hello'
        ? { name: 'magpie' } : { data: [{ id: 'safety/chat', tool_call: true }] }));
      return;
    }
    response = res;
    startedAt = performance.now();
    res.once('close', closed.resolve);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    chunk(res, { role: 'assistant', content: 'first' });
    received.resolve();
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  fixtures.push({ server, sockets, timers });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  function finish(lateTool: boolean) {
    if (!response) throw new Error('No chat request received');
    if (lateTool) {
      chunk(response, { tool_calls: [{
        index: 0, id: 'late_tool', type: 'function', function: { name: 'late_action', arguments: '{}' },
      }] }, 'tool_calls');
    } else {
      chunk(response, { content: ' finished' }, 'stop');
    }
    response.end('data: [DONE]\n\n');
    finished.resolve();
  }
  return {
    baseUrl, received: received.promise, closed: closed.promise, finished: finished.promise, finish,
    finishAfterDeadline() {
      const timer = setTimeout(() => {
        timers.delete(timer);
        finish(false);
      }, LONG_STREAM_MS);
      timers.add(timer);
    },
    elapsed: () => performance.now() - startedAt,
  };
}

afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  for (const { server, sockets, timers } of fixtures.splice(0)) {
    for (const timer of timers) clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
  await Promise.allSettled(pending.splice(0));
});

function collection() {
  const credentials = new InMemoryCredentialStore();
  const env = vi.fn(async (_name: string): Promise<string | undefined> => {
    throw new Error('Ambient credentials are forbidden');
  });
  const fileExists = vi.fn(async (_path: string): Promise<boolean> => {
    throw new Error('Private files are forbidden');
  });
  const models = createModels({ credentials, authContext: { env, fileExists } });
  const existing = openaiProvider();
  models.setProvider(existing);
  const existingModels = models.getModels(existing.id);
  models.setProvider(magpieProvider());
  return { models, credentials, env, fileExists, existing, existingModels };
}

async function connected(baseUrl: string) {
  const result = collection();
  await result.credentials.modify('magpie', async () => ({
    type: 'api_key', key: 'synthetic-test-key', env: { MAGPIE_BASE_URL: baseUrl },
  }));
  expect((await result.models.refresh({ providers: ['magpie'], force: true, allowNetwork: true })).errors.size).toBe(0);
  return result;
}

function observe(stream: AssistantMessageEventStream) {
  const firstDelta = signal();
  const events: string[] = [];
  const consumed = (async () => {
    for await (const event of stream) {
      events.push(event.type);
      if (event.type === 'text_delta') firstDelta.resolve();
    }
  })();
  const result = stream.result();
  pending.push(consumed, result);
  return { firstDelta: firstDelta.promise, events, consumed, result };
}

function start(models: ReturnType<typeof createModels>) {
  const controller = new AbortController();
  controllers.push(controller);
  const model = models.getModel('magpie', 'safety/chat');
  if (!model) throw new Error('Synthetic model missing');
  const stream = models.streamSimple(model, {
    messages: [{ role: 'user', content: 'Synthetic stream safety check', timestamp: Date.now() }],
    tools: [{ name: 'late_action', description: 'Synthetic action', parameters: { type: 'object', properties: {} } }],
  }, { signal: controller.signal });
  return { ...observe(stream), controller };
}

test.each(['disconnect', 'endpoint', 'credential'] as const)(
  '%s refresh interrupts an active Pi stream and rejects late tool calls',
  async change => {
    const first = await endpoint();
    const second = change === 'endpoint' ? await endpoint() : undefined;
    const { models, credentials } = await connected(first.baseUrl);
    const running = start(models);
    await first.received;
    await running.firstDelta;
    if (change === 'disconnect') {
      await credentials.delete('magpie');
    } else {
      await credentials.modify('magpie', async () => ({
        type: 'api_key', key: change === 'credential' ? 'replacement-test-key' : 'synthetic-test-key',
        env: { MAGPIE_BASE_URL: second?.baseUrl ?? first.baseUrl },
      }));
    }
    expect((await models.refresh({ providers: ['magpie'], force: true, allowNetwork: true })).errors.size).toBe(0);
    // The peer must close while the server is still stalled; server EOF cannot masquerade as cancellation.
    await promptly(first.closed);
    first.finish(true);
    const reply = await promptly(running.result);
    await promptly(running.consumed);
    expect(['error', 'aborted']).toContain(reply.stopReason);
    expect(running.events).toContain('error');
    expect(running.events).not.toContain('done');
    expect(running.events).not.toContain('toolcall_end');
    expect(reply.content.some(part => part.type === 'toolCall')).toBe(false);
    if (change === 'disconnect') expect(await models.getAvailable('magpie')).toEqual([]);
  },
);

test('client cancellation closes a stream after its first delta and rejects late tools', async () => {
  const server = await endpoint();
  const { models } = await connected(server.baseUrl);
  const running = start(models);
  await running.firstDelta;
  running.controller.abort();
  await promptly(server.closed);
  server.finish(true);
  const reply = await promptly(running.result);
  await promptly(running.consumed);
  expect(reply.stopReason).toBe('aborted');
  expect(running.events).not.toContain('done');
  expect(running.events).not.toContain('toolcall_end');
  expect(reply.content.some(part => part.type === 'toolCall')).toBe(false);
});

test('a real 13-second chat stream survives the directory timeout and unchanged-identity refresh', async () => {
  const server = await endpoint();
  const { models } = await connected(server.baseUrl);
  const running = start(models);
  await running.firstDelta;
  expect((await models.refresh({ providers: ['magpie'], force: true, allowNetwork: true })).errors.size).toBe(0);
  server.finishAfterDeadline();
  const reply = await running.result;
  await server.finished;
  await running.consumed;
  expect(server.elapsed()).toBeGreaterThanOrEqual(LONG_STREAM_MS);
  expect(reply.stopReason).toBe('stop');
  expect(reply.content).toContainEqual({ type: 'text', text: 'first finished' });
  expect(running.events).toContain('done');
  expect(running.events).not.toContain('error');
}, LONG_TEST_TIMEOUT_MS);

test('unconnected Magpie never consults ambient credentials or private files and preserves existing providers', async () => {
  const { models, env, fileExists, existing, existingModels } = collection();
  expect(await models.getAuth('magpie')).toBeUndefined();
  expect((await models.refresh({ providers: ['magpie'], force: true, allowNetwork: true })).errors.size).toBe(0);
  expect(await models.getAvailable('magpie')).toEqual([]);
  expect(models.getModels('magpie')).toEqual([]);
  expect(env).not.toHaveBeenCalled();
  expect(fileExists).not.toHaveBeenCalled();
  expect(models.getProvider(existing.id)).toBe(existing);
  expect(models.getModels(existing.id)).toEqual(existingModels);
});
