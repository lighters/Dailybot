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
const MESSAGES: Readonly<Record<ConnectorErrorKind, string>> = {
  needs_reauth: '令牌无效或已过期，请在设置 → 连接里重新填写',
  forbidden: '服务拒绝了：令牌缺少这类数据的权限（例如 Issues），请在令牌设置里补上；Dailybot 里的仓库授权不受影响',
  not_found: '没有找到这个仓库或条目，或令牌看不到它',
  rate_limited: '请求太频繁，服务暂时限流，请稍后再试',
  invalid: '服务拒绝了这次请求的内容',
  unavailable: '服务暂时不可用，请稍后再试',
  uncertain: '发送结果不确定：请求可能已经生效，需要核对',
};

function fail(kind: ConnectorErrorKind): ConnectorError {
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

async function readJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > CONNECTOR_RESPONSE_BYTES) throw fail('unavailable');
  if (!/json/iu.test(response.headers.get('content-type') ?? '')) throw fail('unavailable');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > CONNECTOR_RESPONSE_BYTES) throw fail('unavailable');
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw fail('unavailable');
  }
}

/**
 * The only network access a plugin gets. The token is added here and never handed to plugin code; requests stay on
 * the manifest's origin and redirects are not followed, so the token cannot be sent anywhere else.
 */
export function createConnectorHttp(manifest: ConnectorManifest, token: string, fetcher: ConnectorFetch): ConnectorWriteHttp {
  if (new URL(manifest.apiBase).protocol !== 'https:') throw new Error(`连接器 ${manifest.id} 的地址必须是 https`);
  const placement = manifest.auth.placement;

  async function request(method: string, path: string, query: Record<string, QueryValue>, body?: string) {
    const url = resolve(manifest, path);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers = new Headers({ accept: 'application/json', 'user-agent': 'Dailybot' });
    if (placement.kind === 'header') headers.set(placement.name, `${placement.prefix}${token}`);
    else url.searchParams.set(placement.name, token);
    if (body !== undefined) headers.set('content-type', 'application/json');
    const write = method !== 'GET';
    let response: Response;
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
      throw fail(write ? 'uncertain' : 'unavailable');
    }
    if (response.ok) {
      if (!write) return readJson(response);
      // The write was accepted; a reply we cannot read must not be reported as "not sent".
      try {
        return await readJson(response);
      } catch {
        throw fail('uncertain');
      }
    }
    const kind = STATUS_KINDS[response.status];
    if (kind) throw fail(kind);
    if (write && response.status >= 500) throw fail('uncertain');
    throw fail('unavailable');
  }

  return {
    getJson: (path, query = {}) => request('GET', path, query),
    sendJson: (method, path, body) => request(method, path, {}, JSON.stringify(body)),
  };
}
