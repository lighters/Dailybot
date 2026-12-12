import {
  ConnectorError,
  type ConnectorErrorKind,
  type ConnectorManifest,
  type ConnectorWriteHttp,
  type QueryValue,
} from './contract.js';

export type ConnectorFetch = (input: string, init?: RequestInit) => Promise<Response>;

export const CONNECTOR_TIMEOUT_MS = 15_000;
export const CONNECTOR_RESPONSE_BYTES = 1024 * 1024;

const STATUS_KINDS: Readonly<Record<number, ConnectorErrorKind>> = {
  400: 'invalid',
  401: 'needs_reauth',
  403: 'forbidden',
  404: 'not_found',
  410: 'not_found',
  422: 'invalid',
  429: 'rate_limited',
};
// Set by the framework itself; a manifest header must not replace the token, the body type or the target host.
const RESERVED_HEADERS = new Set(['authorization', 'content-type', 'accept', 'host']);
const MESSAGES: Readonly<Record<ConnectorErrorKind, string>> = {
  needs_reauth: '令牌无效或已过期，请在设置 → 连接里重新填写',
  forbidden: '服务拒绝了：这个连接缺少访问这类数据的权限，请在对应应用的令牌或应用权限设置里补上；Dailybot 里给助手的授权不受影响',
  not_found: '没有找到这个仓库或条目，或令牌看不到它',
  rate_limited: '请求太频繁，服务暂时限流，请稍后再试',
  invalid: '服务拒绝了这次请求的内容',
  unavailable: '服务暂时不可用，请稍后再试',
  uncertain: '发送结果不确定：请求可能已经生效，需要核对',
};

/** The framework's readable message for each kind. */
export function connectorFailure(kind: ConnectorErrorKind): ConnectorError {
  return new ConnectorError(kind, MESSAGES[kind]);
}

// A plugin path must stay under apiBase: no scheme, no host, no dot segments (encoded or not).
function resolve(manifest: ConnectorManifest, path: string): URL {
  const decoded = (() => {
    try {
      return decodeURIComponent(path);
    } catch {
      return '';
    }
  })();
  const unsafe = /[\\?#]/u.test(path) || /[\\?#]/u.test(decoded);
  if (!path.startsWith('/') || path.startsWith('//') || unsafe || decoded.split('/').some(part => part === '..' || part === '.')) {
    throw new ConnectorError('invalid', '连接器请求的路径无效');
  }
  const base = new URL(manifest.apiBase);
  const url = new URL(`${base.pathname.replace(/\/$/u, '')}${path}`, base.origin);
  if (url.origin !== base.origin) throw new ConnectorError('invalid', '连接器请求的路径无效');
  return url;
}

// postJson reports every failure as "not sent", so it must never reach an endpoint that changes anything.
function isQueryPath(manifest: ConnectorManifest, path: string): boolean {
  const parts = path.split('/');
  return (manifest.queryPaths ?? []).some(pattern => {
    const expected = pattern.split('/');
    return expected.length === parts.length && expected.every((part, i) => (part === '*' ? parts[i] !== '' : part === parts[i]));
  });
}

async function bodyKind(
  errorKind: NonNullable<ConnectorManifest['errorKind']>,
  response: Response
): Promise<ConnectorErrorKind | undefined> {
  try {
    return errorKind(response.status, await readJson(response));
  } catch {
    return undefined;
  }
}

async function readJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > CONNECTOR_RESPONSE_BYTES) throw connectorFailure('unavailable');
  if (!/json/iu.test(response.headers.get('content-type') ?? '')) throw connectorFailure('unavailable');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > CONNECTOR_RESPONSE_BYTES) throw connectorFailure('unavailable');
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw connectorFailure('unavailable');
  }
}

/**
 * The only network access a plugin gets. The token is added here and never handed to plugin code; requests stay on
 * the manifest's origin and redirects are not followed, so the token cannot be sent anywhere else. Without a token
 * (an app-credentials exchange) nothing is attached.
 */
export function createConnectorHttp(
  manifest: ConnectorManifest,
  token: string | undefined,
  fetcher: ConnectorFetch,
  beforeRequest?: (write: boolean) => void
): ConnectorWriteHttp {
  if (new URL(manifest.apiBase).protocol !== 'https:') throw new Error(`连接器 ${manifest.id} 的地址必须是 https`);
  const placement = manifest.auth.placement;
  const fixed = Object.entries(manifest.headers ?? {});
  const tokenHeader = placement.kind === 'header' ? placement.name.toLowerCase() : undefined;
  const reserved = fixed.find(([name]) => RESERVED_HEADERS.has(name.toLowerCase()) || name.toLowerCase() === tokenHeader);
  if (reserved) throw new Error(`连接器 ${manifest.id} 不能设置请求头 ${reserved[0]}`);

  async function request(method: string, path: string, query: Record<string, QueryValue>, body?: string, write = method !== 'GET') {
    const url = resolve(manifest, path);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers = new Headers({ accept: 'application/json', 'user-agent': 'Dailybot' });
    for (const [name, value] of fixed) headers.set(name, value);
    if (token !== undefined && placement.kind === 'header') headers.set(placement.name, `${placement.prefix}${token}`);
    else if (token !== undefined) url.searchParams.set(placement.name, token);
    if (body !== undefined) headers.set('content-type', 'application/json');
    let response: Response;
    // This trusted local check runs before dispatch, so its refusal must not become an unknown network write.
    beforeRequest?.(write);
    try {
      response = await fetcher(url.toString(), {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(CONNECTOR_TIMEOUT_MS),
      });
    } catch {
      // A write whose connection broke may still have been applied on the other side.
      throw connectorFailure(write ? 'uncertain' : 'unavailable');
    }
    if (response.ok) {
      if (!write) return readJson(response);
      // The write was accepted; a reply we cannot read must not be reported as "not sent".
      try {
        return await readJson(response);
      } catch {
        throw connectorFailure('uncertain');
      }
    }
    const claimed = manifest.errorKind && await bodyKind(manifest.errorKind, response);
    // A 5xx write may have landed whatever its body says; only a rate limit is a definite refusal there.
    const trusted = write && response.status >= 500 && claimed !== 'rate_limited' ? undefined : claimed;
    const kind = trusted ?? STATUS_KINDS[response.status];
    if (kind) throw connectorFailure(kind);
    if (write && response.status >= 500) throw connectorFailure('uncertain');
    throw connectorFailure('unavailable');
  }

  return {
    apiBase: manifest.apiBase,
    getJson: (path, query = {}) => request('GET', path, query),
    postJson: async (path, body) => {
      if (!isQueryPath(manifest, path)) throw new ConnectorError('invalid', '连接器请求的路径无效');
      return request('POST', path, {}, JSON.stringify(body), false);
    },
    sendJson: (method, path, body, query = {}) => request(method, path, query, JSON.stringify(body)),
  };
}

/**
 * For app credentials: `token(fresh)` supplies the exchanged token. A read refused with 401 asks for a fresh token
 * and goes once more; a write is never sent twice, so its 401 stands and the connection needs re-entry.
 */
export function createRefreshingHttp(
  manifest: ConnectorManifest,
  token: (fresh: boolean) => Promise<string>,
  fetcher: ConnectorFetch,
  beforeRequest?: (write: boolean) => void
): ConnectorWriteHttp {
  async function read(call: (http: ConnectorWriteHttp) => Promise<unknown>): Promise<unknown> {
    const current = await token(false);
    try {
      return await call(createConnectorHttp(manifest, current, fetcher, beforeRequest));
    } catch (error) {
      if (!(error instanceof ConnectorError) || error.kind !== 'needs_reauth') throw error;
      return call(createConnectorHttp(manifest, await token(true), fetcher, beforeRequest));
    }
  }
  return {
    apiBase: manifest.apiBase,
    getJson: (path, query) => read(http => http.getJson(path, query)),
    postJson: (path, body) => read(http => http.postJson(path, body)),
    sendJson: async (method, path, body, query) => {
      let current: string;
      try {
        current = await token(false);
      } catch (error) {
        // Only token preparation is inside this catch; no business write has been dispatched yet.
        beforeRequest?.(true);
        throw error;
      }
      return createConnectorHttp(manifest, current, fetcher, beforeRequest).sendJson(method, path, body, query);
    },
  };
}
