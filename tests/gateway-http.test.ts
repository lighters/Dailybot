import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BODY_LIMIT_BYTES, MAX_OUTPUT_TOKENS, UPSTREAM_MODEL, createGatewayServer } from '../src/gateway/server.js';
import { GatewayStore } from '../src/gateway/store.js';
import {
  DEFAULT_EVENTS,
  DEFAULT_INPUT_TOKENS,
  DEFAULT_OUTPUT_TOKENS,
  startFakeAnthropic,
  type FakeAnthropic,
} from './fixtures/fake-anthropic.js';

const UPSTREAM_KEY = 'sk-upstream-TEST';
const REQUEST = { model: 'dailybot-free', max_tokens: 100000, stream: true, messages: [{ role: 'user', content: 'hello' }] };
const SHORT_HEADERS_TIMEOUT_MS = 50;

async function listenLocal(server: Server): Promise<string> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function closeLocal(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}
const BETA = 'fine-grained-tool-streaming-2025-05-14';

describe('gateway http', () => {
  let dir: string;
  let store: GatewayStore;
  let fake: FakeAnthropic;
  let server: FastifyInstance;
  let logs: string[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gateway-http-'));
    store = new GatewayStore(join(dir, 'gateway.sqlite'));
    fake = await startFakeAnthropic();
    logs = [];
    const sink = new Writable({
      write(chunk, _encoding, done) {
        logs.push(String(chunk));
        done();
      },
    });
    server = createGatewayServer({
      store,
      upstreamUrl: fake.url,
      upstreamKey: UPSTREAM_KEY,
      logger: { level: 'info', stream: sink },
    });
    await server.ready();
  });
  afterEach(async () => {
    await server.close();
    await fake.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  async function enroll(name = 'Ann') {
    const { code } = store.createInvite(name);
    const res = await server.inject({ method: 'POST', url: '/v1/devices/redeem', payload: { code, deviceName: 'MacBook' } });
    expect(res.statusCode).toBe(200);
    return res.json<{ token: string; deviceId: string }>();
  }
  const post = (token: string, payload: object = REQUEST, headers: Record<string, string> = {}) =>
    server.inject({ method: 'POST', url: '/v1/messages', headers: { authorization: `Bearer ${token}`, ...headers }, payload });
  const userOf = (token: string) => {
    const auth = store.authenticate(token);
    if (!auth || auth === 'revoked') throw new Error('not authenticated');
    return auth.userId;
  };
  const usageRows = () => {
    const db = new DatabaseSync(join(dir, 'gateway.sqlite'), { readOnly: true });
    try {
      const columns = 'status, http_status AS httpStatus, input_tokens AS inputTokens, output_tokens AS outputTokens';
      return db.prepare(`SELECT ${columns} FROM usage`).all();
    } finally {
      db.close();
    }
  };

  it('redeems an invite once and rejects bad codes with the error header', async () => {
    const { code } = store.createInvite('Ann');
    const ok = await server.inject({ method: 'POST', url: '/v1/devices/redeem', payload: { code, deviceName: 'Mac' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ token: expect.stringMatching(/^dbf_/), deviceId: expect.any(String) });
    const attempts = [{ code, deviceName: 'Mac' }, { code: 'nope', deviceName: 'Mac' }, { code }, { code, deviceName: 'x'.repeat(65) }];
    for (const payload of attempts) {
      const bad = await server.inject({ method: 'POST', url: '/v1/devices/redeem', payload });
      expect(bad.statusCode).toBe(400);
      expect(bad.headers['x-dailybot-free-error']).toBe('invite_invalid');
      expect(bad.json().error.type).toBe('invite_invalid');
    }
  });

  it('forwards with the upstream key and rewritten model', async () => {
    const { token } = await enroll();
    const res = await post(token, REQUEST, { 'anthropic-version': '2023-06-01', 'anthropic-beta': BETA, 'x-extra': 'drop-me' });
    expect(res.statusCode).toBe(200);
    const seen = fake.requests[0];
    expect(seen.path).toBe('/v1/messages');
    expect(seen.headers['x-api-key']).toBe(UPSTREAM_KEY);
    expect(seen.headers.authorization).toBeUndefined();
    expect(seen.headers['x-extra']).toBeUndefined();
    expect(seen.headers['anthropic-version']).toBe('2023-06-01');
    expect(seen.headers['anthropic-beta']).toBe(BETA);
    expect(seen.body.model).toBe(UPSTREAM_MODEL);
    expect(seen.body.max_tokens).toBe(MAX_OUTPUT_TOKENS);
    expect(MAX_OUTPUT_TOKENS).toBe(8192);
    expect(BODY_LIMIT_BYTES).toBe(2 * 1024 * 1024);
  });

  it('accepts x-api-key as the device token', async () => {
    const { token } = await enroll();
    const res = await server.inject({ method: 'POST', url: '/v1/messages', headers: { 'x-api-key': token }, payload: REQUEST });
    expect(res.statusCode).toBe(200);
  });

  it('streams the upstream body and records usage', async () => {
    const { token } = await enroll();
    const res = await post(token);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.body).toBe(DEFAULT_EVENTS.join(''));
    expect(store.usageOf(userOf(token)).used).toBe(1);
    expect(usageRows()).toEqual([
      { status: 'settled', httpStatus: 200, inputTokens: DEFAULT_INPUT_TOKENS, outputTokens: DEFAULT_OUTPUT_TOKENS },
    ]);
  });

  it('supports non-streaming responses and reads usage from the body', async () => {
    const { token } = await enroll();
    fake.script({ kind: 'json', body: { id: 'msg_1', usage: { input_tokens: 5, output_tokens: 3 } } });
    const res = await post(token, { ...REQUEST, stream: false });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe('msg_1');
    expect(usageRows()).toEqual([expect.objectContaining({ inputTokens: 5, outputTokens: 3 })]);
  });

  it('rejects bad and revoked tokens', async () => {
    const { token, deviceId } = await enroll();
    const bad = await post('dbf_unknown');
    expect(bad.statusCode).toBe(401);
    expect(bad.headers['x-dailybot-free-error']).toBe('invalid_token');
    expect(bad.json()).toEqual({ type: 'error', error: { type: 'invalid_token', message: expect.any(String) } });
    expect((await server.inject({ method: 'POST', url: '/v1/messages', payload: REQUEST })).statusCode).toBe(401);
    store.revokeDevice(deviceId);
    const revoked = await post(token);
    expect(revoked.statusCode).toBe(401);
    expect(revoked.headers['x-dailybot-free-error']).toBe('device_revoked');
    expect(revoked.json().error.type).toBe('device_revoked');
    expect(fake.requests).toHaveLength(0);
  });

  it('maps a user revoked after authentication to device_revoked', async () => {
    const { token } = await enroll();
    const reserve = vi.spyOn(store, 'reserve').mockReturnValueOnce('device_revoked');
    const res = await post(token);
    expect(res.statusCode).toBe(401);
    expect(res.headers['x-dailybot-free-error']).toBe('device_revoked');
    reserve.mockRestore();
  });

  it('quota and pause errors carry the header and never reach upstream', async () => {
    const { token } = await enroll();
    const cases: [Parameters<GatewayStore['updateSettings']>[0], number, string][] = [
      [{ perUserDaily: 0 }, 429, 'user_quota_exhausted'],
      [{ perUserDaily: 100, perUserConcurrency: 0 }, 429, 'concurrency_limited'],
      [{ perUserConcurrency: 2, paused: true }, 503, 'service_paused'],
      [{ paused: false, globalDaily: 0 }, 503, 'global_quota_exhausted'],
    ];
    for (const [settings, status, type] of cases) {
      store.updateSettings(settings);
      const res = await post(token);
      expect(res.statusCode).toBe(status);
      expect(res.headers['x-dailybot-free-error']).toBe(type);
      expect(res.json().error.type).toBe(type);
    }
    expect(fake.requests).toHaveLength(0);
  });

  it('upstream failure is 502 and still counts', async () => {
    const { token } = await enroll();
    fake.script({ kind: 'status', status: 500 });
    const res = await post(token);
    expect(res.statusCode).toBe(502);
    expect(res.headers['x-dailybot-free-error']).toBe('upstream_error');
    expect(store.usageOf(userOf(token)).used).toBe(1);
    await fake.close();
    const unreachable = await post(token);
    expect(unreachable.statusCode).toBe(502);
    expect(unreachable.headers['x-dailybot-free-error']).toBe('upstream_error');
    expect(store.usageOf(userOf(token)).used).toBe(2);
    expect(usageRows().every(row => 'status' in row && row.status === 'settled')).toBe(true);
  });

  it('upstream authentication and rate-limit errors become 502 instead of blaming the user', async () => {
    const { token } = await enroll();
    for (const status of [401, 403, 429]) {
      fake.script({ kind: 'status', status });
      const res = await post(token);
      expect(res.statusCode).toBe(502);
      expect(res.headers['x-dailybot-free-error']).toBe('upstream_error');
    }
  });

  it('never follows an upstream redirect, so the upstream key cannot reach another host', async () => {
    const { token } = await enroll();
    const received: string[] = [];
    const elsewhere = createServer((req, res) => {
      received.push(req.url ?? '');
      res.end();
    });
    const target = await listenLocal(elsewhere);
    const redirecting = createServer((_req, res) => {
      res.writeHead(307, { location: `${target}/v1/messages` });
      res.end();
    });
    const redirectUrl = await listenLocal(redirecting);
    const proxy = createGatewayServer({ store, upstreamUrl: redirectUrl, upstreamKey: UPSTREAM_KEY });
    try {
      const headers = { authorization: `Bearer ${token}` };
      const res = await proxy.inject({ method: 'POST', url: '/v1/messages', headers, payload: REQUEST });
      expect(res.statusCode).toBe(502);
      expect(res.headers['x-dailybot-free-error']).toBe('upstream_error');
      expect(received).toEqual([]);
      expect(usageRows()).toEqual([expect.objectContaining({ status: 'settled', httpStatus: 502 })]);
    } finally {
      await proxy.close();
      await closeLocal(redirecting);
      await closeLocal(elsewhere);
    }
  });

  it('gives up on an upstream that never sends headers and releases the slot', async () => {
    const { token } = await enroll();
    const silent = createServer(() => undefined);
    const silentUrl = await listenLocal(silent);
    const proxy = createGatewayServer({
      store,
      upstreamUrl: silentUrl,
      upstreamKey: UPSTREAM_KEY,
      upstreamHeadersTimeoutMs: SHORT_HEADERS_TIMEOUT_MS,
    });
    try {
      const headers = { authorization: `Bearer ${token}` };
      const res = await proxy.inject({ method: 'POST', url: '/v1/messages', headers, payload: REQUEST });
      expect(res.statusCode).toBe(502);
      expect(res.headers['x-dailybot-free-error']).toBe('upstream_error');
      expect(usageRows()).toEqual([expect.objectContaining({ status: 'settled', httpStatus: 502 })]);
    } finally {
      await proxy.close();
      await closeLocal(silent);
    }
  });

  it('rejects a max_tokens that is not a positive integer without spending quota', async () => {
    const { token } = await enroll();
    for (const maxTokens of [0, -1, 1.5, '100', null]) {
      const res = await post(token, { ...REQUEST, max_tokens: maxTokens });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.type).toBe('invalid_request_error');
    }
    expect(store.usageOf(userOf(token)).used).toBe(0);
    expect(fake.requests).toHaveLength(0);
  });

  it('passes other upstream client errors through', async () => {
    const { token } = await enroll();
    fake.script({ kind: 'status', status: 400, body: '{"type":"error","error":{"type":"invalid_request_error","message":"bad"}}' });
    const res = await post(token);
    expect(res.statusCode).toBe(400);
    expect(res.headers['x-dailybot-free-error']).toBeUndefined();
  });

  it('rejects malformed and oversized bodies without spending quota', async () => {
    const { token } = await enroll();
    const notObject = await server.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: '[1]',
    });
    expect(notObject.statusCode).toBe(400);
    const huge = await post(token, { ...REQUEST, messages: [{ role: 'user', content: 'x'.repeat(BODY_LIMIT_BYTES) }] });
    expect(huge.statusCode).toBe(413);
    expect(store.usageOf(userOf(token)).used).toBe(0);
    expect(fake.requests).toHaveLength(0);
  });

  it('client abort releases the concurrency slot and still counts', async () => {
    const { token } = await enroll();
    const settle = store.settle.bind(store);
    let settled = 0;
    const waiting: (() => void)[] = [];
    vi.spyOn(store, 'settle').mockImplementation((callId, result) => {
      settle(callId, result);
      settled += 1;
      for (const resolve of waiting.splice(0)) resolve();
    });
    const settledCount = async (count: number) => {
      while (settled < count) await new Promise<void>(resolve => waiting.push(resolve));
    };
    const address = await server.listen({ port: 0, host: '127.0.0.1' });
    const call = (signal?: AbortSignal) =>
      fetch(`${address}/v1/messages`, {
        method: 'POST',
        // A pooled fetch client can open replacement sockets after abort and hold fixture shutdown open.
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', connection: 'close' },
        body: JSON.stringify(REQUEST),
        signal,
      });
    const openHanging = async (count: number) => {
      const controllers: AbortController[] = [];
      for (let index = 0; index < count; index += 1) {
        fake.script({ kind: 'hang' });
        const controller = new AbortController();
        controllers.push(controller);
        expect((await call(controller.signal)).status).toBe(200);
      }
      return controllers;
    };
    const first = await openHanging(2);
    const refused = await call();
    expect(refused.status).toBe(429);
    expect(refused.headers.get('x-dailybot-free-error')).toBe('concurrency_limited');
    for (const controller of first) controller.abort();
    await settledCount(2);
    await fake.whenClosed(2);
    const second = await openHanging(2);
    expect(store.usageOf(userOf(token)).used).toBe(4);
    for (const controller of second) controller.abort();
    await settledCount(4);
    await fake.whenClosed(4);
    expect(usageRows().map(row => row.httpStatus)).toEqual([499, 499, 499, 499]);
  });

  it('settles the reservation when the client closed before the handler attached its listener', async () => {
    const { token } = await enroll();
    const early = createGatewayServer({ store, upstreamUrl: fake.url, upstreamKey: UPSTREAM_KEY });
    early.addHook('preHandler', async (request, reply) => {
      if (request.url !== '/v1/messages') return;
      request.raw.socket.destroy();
      await once(reply.raw, 'close');
    });
    const settled = new Promise<void>(resolve => {
      const settle = store.settle.bind(store);
      vi.spyOn(store, 'settle').mockImplementation((callId, result) => {
        settle(callId, result);
        resolve();
      });
    });
    const address = await early.listen({ port: 0, host: '127.0.0.1' });
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    await expect(fetch(`${address}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(REQUEST) })).rejects.toThrow();
    await settled;
    await early.close();
    expect(usageRows()).toEqual([expect.objectContaining({ status: 'settled', httpStatus: 499 })]);
    expect(store.usageOf(userOf(token)).used).toBe(1);
    expect(typeof store.reserve(userOf(token))).toBe('object');
    expect(typeof store.reserve(userOf(token))).toBe('object');
    expect(fake.requests).toHaveLength(0);
  });

  it('only the messages path is proxied', async () => {
    const { token } = await enroll();
    for (const [method, url] of [['GET', '/v1/models'], ['POST', '/v1/complete'], ['GET', '/v1/messages']] as const) {
      const res = await server.inject({ method, url, headers: { authorization: `Bearer ${token}` } });
      expect(res.statusCode).toBe(404);
    }
    expect(fake.requests).toHaveLength(0);
  });

  it('reports usage and revokes only the calling device', async () => {
    const first = await enroll('Ann');
    await post(first.token);
    const usage = await server.inject({ method: 'GET', url: '/v1/usage', headers: { authorization: `Bearer ${first.token}` } });
    expect(usage.json()).toEqual({ used: 1, limit: 100, service: 'ok' });
    expect((await server.inject({ method: 'GET', url: '/v1/usage' })).statusCode).toBe(401);
    const revoke = await server.inject({ method: 'POST', url: '/v1/devices/self/revoke', headers: { 'x-api-key': first.token } });
    expect(revoke.statusCode).toBe(204);
    const after = await post(first.token);
    expect(after.headers['x-dailybot-free-error']).toBe('device_revoked');
  });

  it('request bodies and secrets are not logged', async () => {
    const { token } = await enroll();
    await post(token, { ...REQUEST, messages: [{ role: 'user', content: 'SECRET-PROMPT' }] });
    await post('dbf_unknown');
    const text = logs.join('');
    expect(text).toContain('/v1/messages');
    expect(text).not.toContain('SECRET-PROMPT');
    expect(text).not.toContain(UPSTREAM_KEY);
    expect(text).not.toContain(token);
  });

  it('logs only method, path, status and duration', async () => {
    await server.inject({ method: 'GET', url: '/v1/usage?secret=QUERY-VALUE', remoteAddress: '203.0.113.9' });
    const text = logs.join('');
    expect(text).toContain('/v1/usage');
    expect(text).not.toContain('QUERY-VALUE');
    expect(text).not.toContain('203.0.113.9');
    expect(text).not.toContain('remoteAddress');
    expect(text).not.toContain('hostname');
  });
});
