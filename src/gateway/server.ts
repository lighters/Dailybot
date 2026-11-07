import { Readable } from 'node:stream';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import type { GatewayStore } from './store.js';
import type { FreeErrorType } from '../contracts/free-errors.js';

export const UPSTREAM_MODEL = 'MiniMax-M3';
export const MAX_OUTPUT_TOKENS = 8192;
export const BODY_LIMIT_BYTES = 2 * 1024 * 1024;
const UPSTREAM_HEADERS_TIMEOUT_MS = 60_000;

const MAX_NAME_LENGTH = 64;
const MAX_CODE_LENGTH = 64;
const MAX_SSE_LINE_CHARS = 4 * 1024 * 1024;
const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';
const CLIENT_CLOSED_STATUS = 499;
const BAD_GATEWAY_STATUS = 502;
const ERROR_HEADER = 'x-dailybot-free-error';

const MESSAGES: Record<FreeErrorType, string> = {
  invalid_token: '设备令牌无效，请重新输入邀请码',
  device_revoked: '此设备已被撤销，请重新输入邀请码',
  invite_invalid: '邀请码无效、已被使用，或设备名称不合法',
  user_quota_exhausted: '今日免费额度已用完',
  concurrency_limited: '同时进行的免费请求过多，请稍后重试',
  service_paused: '免费模型暂时暂停',
  global_quota_exhausted: '免费模型额度暂时用完',
  upstream_error: '免费模型上游暂时不可用',
};
const STATUS: Record<FreeErrorType, number> = {
  invalid_token: 401,
  device_revoked: 401,
  invite_invalid: 400,
  user_quota_exhausted: 429,
  concurrency_limited: 429,
  service_paused: 503,
  global_quota_exhausted: 503,
  upstream_error: BAD_GATEWAY_STATUS,
};
const MALFORMED_REQUEST = '请求格式无效';
const INVALID_MAX_TOKENS = 'max_tokens 必须是正整数';
const BODY_TOO_LARGE = '请求体超过 2 MiB';
const INTERNAL_ERROR = '网关内部错误';
// The upstream key belongs to the gateway, so these statuses are the gateway's problem, never the user's.
const UPSTREAM_FAULT_STATUSES: ReadonlySet<number> = new Set([401, 403, 429]);

// Privacy policy: only method, path (no query string), status and duration are ever logged; no client address or hostname.
const LOG_SERIALIZERS = {
  req: (request: FastifyRequest) => ({ method: request.method, url: request.url.split('?')[0] }),
  res: (response: { statusCode: number }) => ({ statusCode: response.statusCode }),
};

function restrictedLogger(logger: GatewayServerOptions['logger']): FastifyServerOptions['logger'] {
  if (!logger) return false;
  const base = typeof logger === 'object' ? logger : {};
  return { ...base, base: null, serializers: LOG_SERIALIZERS };
}

export interface GatewayServerOptions {
  store: GatewayStore;
  upstreamUrl: string;
  upstreamKey: string;
  /** Enables enterprise OpenAI forwarding; the model is server-owned, never supplied by clients. */
  openAIModel?: string;
  fetch?: typeof fetch;
  /** Bounds the wait for upstream response headers only; a stream that has started is never cut by it. */
  upstreamHeadersTimeoutMs?: number;
  logger?: FastifyServerOptions['logger'];
}

interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberField(source: unknown, key: string): number | undefined {
  if (!isRecord(source)) return undefined;
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function usageOfJson(body: unknown): TokenUsage {
  const usage = isRecord(body) ? body.usage : undefined;
  return {
    inputTokens: numberField(usage, 'input_tokens') ?? numberField(usage, 'prompt_tokens'),
    outputTokens: numberField(usage, 'output_tokens') ?? numberField(usage, 'completion_tokens'),
  };
}

/** Reads token counts out of an SSE stream without altering or retaining the bytes that pass through. */
class SseUsageTracker {
  private readonly decoder = new TextDecoder();
  private tail = '';
  private usage: TokenUsage = {};

  push(chunk: Uint8Array): void {
    this.tail += this.decoder.decode(chunk, { stream: true });
    const lines = this.tail.split('\n');
    this.tail = lines.pop() ?? '';
    if (this.tail.length > MAX_SSE_LINE_CHARS) this.tail = '';
    for (const line of lines) this.read(line);
  }

  result(): TokenUsage {
    return this.usage;
  }

  private read(line: string): void {
    if (!line.startsWith('data:')) return;
    const event = parseJson(line.slice('data:'.length).trim());
    if (!isRecord(event)) return;
    if (Array.isArray(event.choices)) {
      const usage = usageOfJson(event);
      this.usage = {
        inputTokens: usage.inputTokens ?? this.usage.inputTokens,
        outputTokens: usage.outputTokens ?? this.usage.outputTokens,
      };
      return;
    }
    const usage = event.type === 'message_start' && isRecord(event.message) ? event.message.usage : event.usage;
    if (event.type === 'message_start') {
      this.usage = { ...this.usage, inputTokens: numberField(usage, 'input_tokens') ?? this.usage.inputTokens };
    } else if (event.type === 'message_delta') {
      this.usage = {
        inputTokens: numberField(usage, 'input_tokens') ?? this.usage.inputTokens,
        outputTokens: numberField(usage, 'output_tokens') ?? this.usage.outputTokens,
      };
    }
  }
}

function fail(reply: FastifyReply, type: FreeErrorType) {
  return reply
    .code(STATUS[type])
    .header(ERROR_HEADER, type)
    .send({ type: 'error', error: { type, message: MESSAGES[type] } });
}

function plainError(reply: FastifyReply, status: number, message: string) {
  return reply.code(status).send({ type: 'error', error: { type: 'invalid_request_error', message } });
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function deviceToken(request: FastifyRequest): string | undefined {
  const authorization = headerValue(request.headers.authorization);
  const bearer = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  return bearer || headerValue(request.headers['x-api-key'])?.trim() || undefined;
}

export function createGatewayServer(options: GatewayServerOptions): FastifyInstance {
  const { store, upstreamKey } = options;
  const upstreamFetch = options.fetch ?? fetch;
  const headersTimeoutMs = options.upstreamHeadersTimeoutMs ?? UPSTREAM_HEADERS_TIMEOUT_MS;
  const upstreamEndpoint = `${options.upstreamUrl.replace(/\/+$/, '')}/v1/messages`;
  const server = Fastify({ logger: restrictedLogger(options.logger), bodyLimit: BODY_LIMIT_BYTES });

  server.setErrorHandler((error, _request, reply) => {
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return plainError(reply, 413, BODY_TOO_LARGE);
    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) return plainError(reply, 400, MALFORMED_REQUEST);
    return plainError(reply, 500, INTERNAL_ERROR);
  });

  function authenticate(request: FastifyRequest, reply: FastifyReply): { userId: string; deviceId: string } | undefined {
    const token = deviceToken(request);
    const enterprise = Boolean(options.openAIModel);
    const expectedPrefix = enterprise ? 'dbe_' : 'dbf_';
    const auth = token?.startsWith(expectedPrefix) ? store.authenticate(token) : undefined;
    if (!auth) fail(reply, 'invalid_token');
    else if (auth === 'revoked') fail(reply, 'device_revoked');
    else return auth;
    return undefined;
  }

  server.post('/v1/devices/redeem', async (request, reply) => {
    const body = request.body;
    const code = isRecord(body) ? body.code : undefined;
    const deviceName = isRecord(body) ? body.deviceName : undefined;
    const valid =
      typeof code === 'string' && code.length > 0 && code.length <= MAX_CODE_LENGTH &&
      typeof deviceName === 'string' && deviceName.length > 0 && deviceName.length <= MAX_NAME_LENGTH;
    const device = valid && !options.openAIModel ? store.redeem(code, deviceName) : undefined;
    if (!device) return fail(reply, 'invite_invalid');
    return { token: device.token, deviceId: device.deviceId };
  });

  server.get('/v1/usage', async (request, reply) => {
    const auth = authenticate(request, reply);
    if (!auth) return reply;
    return store.usageOf(auth.userId);
  });

  server.post('/v1/devices/self/revoke', async (request, reply) => {
    const auth = authenticate(request, reply);
    if (!auth) return reply;
    store.revokeDevice(auth.deviceId);
    return reply.code(204).send();
  });

  async function forward(request: FastifyRequest, reply: FastifyReply, openAI = false) {
    const auth = authenticate(request, reply);
    if (!auth) return reply;
    const body = request.body;
    if (!isRecord(body)) return plainError(reply, 400, MALFORMED_REQUEST);
    if (openAI && (!Array.isArray(body.messages) || body.messages.length === 0)) {
      return plainError(reply, 400, MALFORMED_REQUEST);
    }
    const requested = body.max_tokens === undefined && openAI ? body.max_completion_tokens : body.max_tokens;
    if (requested !== undefined && !(Number.isInteger(requested) && Number(requested) >= 1)) {
      return plainError(reply, 400, INVALID_MAX_TOKENS);
    }
    const maxTokens = Math.min(typeof requested === 'number' ? requested : MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS);
    const forwarded = JSON.stringify(openAI ? {
      ...body, model: options.openAIModel, max_tokens: maxTokens, max_completion_tokens: undefined,
      ...(body.stream === true ? { stream_options: { include_usage: true } } : {}),
    } : { ...body, model: UPSTREAM_MODEL, max_tokens: maxTokens });

    const reserved = store.reserve(auth.userId);
    if (typeof reserved === 'string') return fail(reply, reserved);

    // One request settles exactly once, whichever of completion, upstream failure or client close happens first.
    let finished = false;
    const finish = (status: number, usage: TokenUsage = {}) => {
      if (finished) return;
      finished = true;
      store.settle(reserved.callId, { status, ...usage });
    };
    const controller = new AbortController();
    reply.raw.once('close', () => {
      if (reply.raw.writableFinished) return;
      controller.abort();
      finish(CLIENT_CLOSED_STATUS);
    });
    // A close that fired before the listener existed never fires again, and nothing downstream would settle the reservation.
    if (reply.raw.destroyed || request.raw.destroyed) {
      controller.abort();
      finish(CLIENT_CLOSED_STATUS);
      return reply;
    }

    const headers: Record<string, string> = openAI ? {
      authorization: `Bearer ${upstreamKey}`, 'content-type': 'application/json',
    } : {
      'x-api-key': upstreamKey,
      'content-type': 'application/json',
      'anthropic-version': headerValue(request.headers['anthropic-version']) ?? DEFAULT_ANTHROPIC_VERSION,
    };
    const beta = headerValue(request.headers['anthropic-beta']);
    if (!openAI && beta) headers['anthropic-beta'] = beta;

    let upstream: Response;
    const headersTimer = setTimeout(() => controller.abort(), headersTimeoutMs);
    try {
      // A redirect would resend x-api-key to whatever host it names, since fetch strips only Authorization cross-origin.
      const endpoint = openAI
        ? `${options.upstreamUrl.replace(/\/+$/u, '')}/chat/completions` : upstreamEndpoint;
      upstream = await upstreamFetch(endpoint, {
        method: 'POST',
        headers,
        body: forwarded,
        signal: controller.signal,
        redirect: 'error',
      });
    } catch {
      finish(BAD_GATEWAY_STATUS);
      return fail(reply, 'upstream_error');
    } finally {
      clearTimeout(headersTimer);
    }
    if (upstream.status >= 500 || UPSTREAM_FAULT_STATUSES.has(upstream.status) || (openAI && !upstream.ok)) {
      await upstream.body?.cancel().catch(() => undefined);
      finish(BAD_GATEWAY_STATUS);
      return fail(reply, 'upstream_error');
    }

    const contentType = upstream.headers.get('content-type') ?? 'application/json';
    if (upstream.ok && contentType.includes('text/event-stream') && upstream.body) {
      const source = upstream.body;
      const tracker = new SseUsageTracker();
      async function* relay() {
        let status = upstream.status;
        try {
          for await (const chunk of source) {
            tracker.push(chunk);
            yield chunk;
          }
        } catch (error) {
          status = BAD_GATEWAY_STATUS;
          throw error;
        } finally {
          finish(status, tracker.result());
        }
      }
      reply.header('cache-control', 'no-cache');
      return reply.code(upstream.status).header('content-type', contentType).send(Readable.from(relay()));
    }

    try {
      const text = await upstream.text();
      finish(upstream.status, upstream.ok ? usageOfJson(parseJson(text)) : {});
      return reply.code(upstream.status).header('content-type', contentType).send(text);
    } catch {
      finish(BAD_GATEWAY_STATUS);
      return fail(reply, 'upstream_error');
    }
  }
  if (options.openAIModel) {
    server.post('/v1/chat/completions', (request, reply) => forward(request, reply, true));
  } else {
    server.post('/v1/messages', (request, reply) => forward(request, reply));
  }

  return server;
}
