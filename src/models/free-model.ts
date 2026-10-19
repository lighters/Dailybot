import { createProvider, type ApiKeyAuth, type Provider } from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { MINIMAX_CN_MODELS } from '@earendil-works/pi-ai/providers/minimax-cn.models';
import { modelFetch } from './transport.js';

export const FREE_PROVIDER_ID = 'dailybot-free';
export const FREE_MODEL_ID = 'dailybot-free';
const FREE_PROVIDER_NAME = 'Dailybot 免费模型';
const FREE_KEY_NAME = 'Dailybot 免费模型设备令牌';
const GATEWAY_TIMEOUT_MS = 10_000;
const ERROR_HEADER = 'x-dailybot-free-error';
// The gateway's whole error vocabulary; any other header value is not the gateway's and is ignored.
const FREE_ERROR_TYPES: ReadonlySet<string> = new Set([
  'invalid_token',
  'device_revoked',
  'invite_invalid',
  'user_quota_exhausted',
  'concurrency_limited',
  'service_paused',
  'global_quota_exhausted',
  'upstream_error',
]);
const MAX_TOKEN_LENGTH = 512;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost']);

/** Returns the gateway origin and path without a trailing slash, or undefined when the value cannot be trusted. */
export function parseGatewayUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  // Plain http would expose the device token on the wire; loopback is allowed only for a gateway on this Mac.
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
  if (!secure || url.username || url.password || url.search || url.hash) return undefined;
  return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;
}

// Ambient-only auth: no `login`, so the free provider never offers itself as an ordinary key connection.
const deviceTokenAuth: ApiKeyAuth = {
  name: FREE_KEY_NAME,
  resolve: async ({ credential, signal }) => {
    signal.throwIfAborted();
    return credential?.key ? { auth: { apiKey: credential.key }, source: 'stored credential' } : undefined;
  },
};

export function freeProvider(gatewayUrl: string): Provider {
  const freeModel = {
    ...MINIMAX_CN_MODELS['MiniMax-M3'],
    id: FREE_MODEL_ID,
    name: FREE_PROVIDER_NAME,
    provider: FREE_PROVIDER_ID,
    baseUrl: gatewayUrl,
  };
  return createProvider({
    id: FREE_PROVIDER_ID,
    name: FREE_PROVIDER_NAME,
    baseUrl: gatewayUrl,
    auth: { apiKey: deviceTokenAuth },
    models: [freeModel],
    api: anthropicMessagesApi(),
  });
}

/** Reads the gateway's error type from a failed response, accepting only the values the gateway defines. */
export function freeErrorOf(headers: Headers): string | undefined {
  const value = headers.get(ERROR_HEADER);
  return value !== null && FREE_ERROR_TYPES.has(value) ? value : undefined;
}

export type GatewayReply =
  | { kind: 'ok'; body: unknown }
  | { kind: 'error'; status: number; errorType?: string }
  | { kind: 'unreachable' };

/** Calls the gateway; bodies of failed responses are dropped because they are not ours to show. */
export async function callGateway(
  gatewayUrl: string,
  path: string,
  init: { method: 'GET' | 'POST'; token?: string; body?: unknown },
): Promise<GatewayReply> {
  const headers: Record<string, string> = {};
  if (init.token) headers['x-api-key'] = init.token;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  let response: Response;
  try {
    response = await modelFetch()(`${gatewayUrl}${path}`, {
      method: init.method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
    });
  } catch {
    return { kind: 'unreachable' };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: 'error', status: response.status, errorType: response.headers.get(ERROR_HEADER) ?? undefined };
  }
  if (response.status === 204) return { kind: 'ok', body: undefined };
  try {
    return { kind: 'ok', body: await response.json() };
  } catch {
    return { kind: 'unreachable' };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function tokenOf(body: unknown): string | undefined {
  const token = isRecord(body) ? body.token : undefined;
  return typeof token === 'string' && token.length > 0 && token.length <= MAX_TOKEN_LENGTH ? token : undefined;
}

export interface FreeUsage {
  used: number;
  limit: number;
  service: 'ok' | 'exhausted' | 'paused';
}

const SERVICES: ReadonlySet<string> = new Set(['ok', 'exhausted', 'paused']);

function isService(value: unknown): value is FreeUsage['service'] {
  return typeof value === 'string' && SERVICES.has(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

export function usageOf(body: unknown): FreeUsage | undefined {
  if (!isRecord(body)) return undefined;
  const { used, limit, service } = body;
  if (!isCount(used) || !isCount(limit) || !isService(service)) return undefined;
  return { used, limit, service };
}
