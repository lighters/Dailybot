import { describe, expect, it } from 'vitest';
import { ConnectorError, type ConnectorManifest } from '../src/connectors/framework/contract.js';
import { createConnectorHttp, createRefreshingHttp, type ConnectorFetch } from '../src/connectors/framework/http.js';

const TOKEN = 'tok-secret-123';

function manifest(placement: ConnectorManifest['auth']['placement']): ConnectorManifest {
  return {
    id: 'demo',
    name: 'Demo',
    description: 'demo',
    version: 1,
    apiBase: 'https://api.example.com/v5',
    auth: { kind: 'token', fields: [], tokenField: 'token', placement, tokenUrl: 'https://example.com', scopesHint: '' },
    resource: { kind: 'repository', label: '仓库' },
  };
}
const BEARER = { kind: 'header', name: 'Authorization', prefix: 'Bearer ' } as const;

type Seen = { url: string; init: RequestInit | undefined };
function fake(respond: (url: string) => Response | Promise<Response>): { fetch: ConnectorFetch; seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    fetch: async (input, init) => {
      seen.push({ url: String(input), init });
      return respond(String(input));
    },
  };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function failure(promise: Promise<unknown>): Promise<ConnectorError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ConnectorError) return error;
    throw error;
  }
  throw new Error('expected a ConnectorError');
}

describe('connector http', () => {
  it('resolves paths under the api base and adds the token as a header', async () => {
    const { fetch, seen } = fake(() => json({ ok: true }));
    const http = createConnectorHttp(manifest(BEARER), TOKEN, fetch);
    expect(await http.getJson('/repos/a/b/issues', { state: 'open', since: undefined, per_page: 5 })).toEqual({ ok: true });
    expect(seen[0].url).toBe('https://api.example.com/v5/repos/a/b/issues?state=open&per_page=5');
    expect(new Headers(seen[0].init?.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(seen[0].init?.redirect).toBe('manual');
  });

  it('can put the token in the query instead', async () => {
    const { fetch, seen } = fake(() => json([]));
    await createConnectorHttp(manifest({ kind: 'query', name: 'access_token' }), TOKEN, fetch).getJson('/user');
    expect(seen[0].url).toBe(`https://api.example.com/v5/user?access_token=${TOKEN}`);
  });

  it('refuses paths that leave the api base, before any request', async () => {
    const { fetch, seen } = fake(() => json({}));
    const http = createConnectorHttp(manifest(BEARER), TOKEN, fetch);
    for (const path of ['https://evil.example.org/x', '//evil.example.org/x', '/../v4/user', 'repos/a', '/a/%2e%2e/b']) {
      expect((await failure(http.getJson(path))).kind, path).toBe('invalid');
    }
    expect(seen).toEqual([]);
  });

  it('does not follow redirects', async () => {
    const { fetch } = fake(() => new Response(null, { status: 302, headers: { location: 'https://evil.example.org/' } }));
    expect((await failure(createConnectorHttp(manifest(BEARER), TOKEN, fetch).getJson('/user'))).kind).toBe('unavailable');
  });

  it('maps statuses to readable product states without leaking the token or the url', async () => {
    const cases: [number, string][] = [[401, 'needs_reauth'], [403, 'forbidden'], [404, 'not_found'], [429, 'rate_limited'],
      [422, 'invalid'], [500, 'unavailable']];
    for (const [status, kind] of cases) {
      const { fetch } = fake(() => json({ message: `bad ${TOKEN}` }, status));
      const error = await failure(createConnectorHttp(manifest({ kind: 'query', name: 'access_token' }), TOKEN, fetch)
        .getJson('/user'));
      expect(error.kind, String(status)).toBe(kind);
      expect(error.message).not.toContain(TOKEN);
      expect(error.message).not.toContain('api.example.com');
    }
  });

  it('words a refusal for any connector, not only GitHub repositories', async () => {
    const { fetch } = fake(() => json({}, 403));
    const error = await failure(createConnectorHttp(manifest(BEARER), TOKEN, fetch).getJson('/user'));
    expect(error.message).toContain('权限');
    for (const word of ['Issues', '仓库']) expect(error.message).not.toContain(word);
  });

  it('treats a failed or interrupted write as uncertain, and a refused one as definite', async () => {
    const http5 = createConnectorHttp(manifest(BEARER), TOKEN, fake(() => json({}, 502)).fetch);
    expect((await failure(http5.sendJson('POST', '/repos/a/b/issues', { title: 't' }))).kind).toBe('uncertain');
    const dropped = createConnectorHttp(manifest(BEARER), TOKEN, async () => { throw new TypeError('socket hang up'); });
    expect((await failure(dropped.sendJson('POST', '/repos/a/b/issues', {}))).kind).toBe('uncertain');
    const refused = createConnectorHttp(manifest(BEARER), TOKEN, fake(() => json({}, 422)).fetch);
    expect((await failure(refused.sendJson('POST', '/repos/a/b/issues', {}))).kind).toBe('invalid');
  });

  it('sends the write body as json once', async () => {
    const { fetch, seen } = fake(() => json({ number: 7 }, 201));
    const http = createConnectorHttp(manifest(BEARER), TOKEN, fetch);
    expect(await http.sendJson('POST', '/repos/a/b/issues', { title: 'T' })).toEqual({ number: 7 });
    expect(seen).toHaveLength(1);
    expect(seen[0].init?.method).toBe('POST');
    expect(seen[0].init?.body).toBe(JSON.stringify({ title: 'T' }));
  });

  it('rejects oversized and non-json responses', async () => {
    const big = fake(() => new Response('x'.repeat(1024 * 1024 + 1), { headers: { 'content-type': 'application/json' } }));
    expect((await failure(createConnectorHttp(manifest(BEARER), TOKEN, big.fetch).getJson('/user'))).kind)
      .toBe('unavailable');
    const html = fake(() => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }));
    expect((await failure(createConnectorHttp(manifest(BEARER), TOKEN, html.fetch).getJson('/user'))).kind)
      .toBe('unavailable');
  });
});

describe('connector http edge cases', () => {
  it('rejects backslashes, queries and fragments smuggled into a plugin path', async () => {
    const { fetch, seen } = fake(() => json({}));
    const http = createConnectorHttp(manifest(BEARER), TOKEN, fetch);
    for (const path of ['/repos/a\\..\\..\\user', '/repos/a?x=1', '/repos/a#frag', '/repos/a%5C..%5Cuser']) {
      expect((await failure(http.getJson(path))).kind, path).toBe('invalid');
    }
    expect(seen).toEqual([]);
  });

  it('treats an accepted write with an unreadable reply as uncertain, not failed', async () => {
    const html = fake(() => new Response('<html>ok</html>', { status: 201, headers: { 'content-type': 'text/html' } }));
    const http = createConnectorHttp(manifest(BEARER), TOKEN, html.fetch);
    expect((await failure(http.sendJson('POST', '/repos/a/b/issues', {}))).kind).toBe('uncertain');
  });
});

describe('connector http with an exchanged token', () => {
  function refreshing() {
    const tokens: boolean[] = [];
    const { fetch, seen } = fake(() => json({}, 401));
    const token = async (fresh: boolean) => {
      tokens.push(fresh);
      return `t-${tokens.length}`;
    };
    return { http: createRefreshingHttp(manifest(BEARER), token, fetch), seen, tokens };
  }

  it('a read refused with 401 is retried once with a fresh token', async () => {
    const { http, seen, tokens } = refreshing();
    expect((await failure(http.getJson('/user'))).kind).toBe('needs_reauth');
    expect(seen).toHaveLength(2);
    expect(tokens).toEqual([false, true]);
  });

  it('a write refused with 401 is not sent again', async () => {
    const { http, seen } = refreshing();
    expect((await failure(http.sendJson('POST', '/repos/a/b/issues', {}))).kind).toBe('needs_reauth');
    expect(seen).toHaveLength(1);
  });
});

describe('connector http for services with fixed headers and read-only POST queries', () => {
  const versioned = (headers: Record<string, string>): ConnectorManifest => ({ ...manifest(BEARER), headers });
  const querying = (): ConnectorManifest => ({ ...manifest(BEARER), queryPaths: ['/search', '/data_sources/*/query'] });

  it('sends the manifest headers on every request, alongside the token', async () => {
    const { fetch, seen } = fake(() => json({}));
    const http = createConnectorHttp(versioned({ 'Notion-Version': '2026-03-11' }), TOKEN, fetch);
    await http.getJson('/users/me');
    await http.sendJson('PATCH', '/blocks/b1/children', {});
    for (const request of seen) {
      const headers = new Headers(request.init?.headers);
      expect(headers.get('Notion-Version')).toBe('2026-03-11');
      expect(headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    }
  });

  it('refuses manifest headers that would replace the token, the body type or the host', () => {
    const { fetch } = fake(() => json({}));
    for (const name of ['Authorization', 'content-type', 'Accept', 'host']) {
      expect(() => createConnectorHttp(versioned({ [name]: 'x' }), TOKEN, fetch)).toThrow();
    }
  });

  it('refuses a manifest header that shares its name with the token header', () => {
    const { fetch } = fake(() => json({}));
    const keyed: ConnectorManifest = { ...versioned({ 'x-api-key': 'x' }), auth: { ...manifest(BEARER).auth, placement: {
      kind: 'header', name: 'X-Api-Key', prefix: '' } } };
    expect(() => createConnectorHttp(keyed, TOKEN, fetch)).toThrow();
  });

  it('a POST query goes only to paths the manifest lists as queries', async () => {
    const { fetch, seen } = fake(() => json({}));
    const http = createConnectorHttp(querying(), TOKEN, fetch);
    await http.postJson('/data_sources/ds1/query', {});
    expect(seen).toHaveLength(1);
    for (const path of ['/pages', '/data_sources/ds1/query/extra', '/data_sources//query', '/blocks/b1/children']) {
      expect((await failure(http.postJson(path, {}))).kind).toBe('invalid');
    }
    expect((await failure(createConnectorHttp(manifest(BEARER), TOKEN, fetch).postJson('/search', {}))).kind).toBe('invalid');
    expect(seen).toHaveLength(1);
  });

  it('a read-only POST query fails as unavailable, never as uncertain', async () => {
    const { fetch, seen } = fake(() => json({}, 503));
    const http = createConnectorHttp(querying(), TOKEN, fetch);
    expect((await failure(http.postJson('/search', { query: 'x' }))).kind).toBe('unavailable');
    expect(seen[0].init?.method).toBe('POST');
    expect(seen[0].init?.body).toBe(JSON.stringify({ query: 'x' }));
    const dropped = createConnectorHttp(querying(), TOKEN, async () => {
      throw new TypeError('socket hang up');
    });
    expect((await failure(dropped.postJson('/search', {}))).kind).toBe('unavailable');
  });

  it('a read-only POST query refused with 401 is retried once with a fresh token', async () => {
    const tokens: boolean[] = [];
    const { fetch, seen } = fake(() => json({}, 401));
    const http = createRefreshingHttp(querying(), async fresh => {
      tokens.push(fresh);
      return `t-${tokens.length}`;
    }, fetch);
    expect((await failure(http.postJson('/search', {}))).kind).toBe('needs_reauth');
    expect(seen).toHaveLength(2);
    expect(tokens).toEqual([false, true]);
  });
});

describe('connector http for services that put errors in the body or ids in the query', () => {
  // Feishu answers most failures with HTTP 400 and a numeric code in the body.
  const coded = (): ConnectorManifest => ({
    ...manifest(BEARER),
    errorKind: (_status, body) => {
      const code = typeof body === 'object' && body !== null && 'code' in body ? body.code : undefined;
      if (code === 99991663) return 'needs_reauth';
      if (code === 99991400) return 'rate_limited';
      return undefined;
    },
  });

  it('a write can carry query parameters, still under the api base', async () => {
    const { fetch, seen } = fake(() => json({ ok: true }));
    await createConnectorHttp(manifest(BEARER), TOKEN, fetch).sendJson('POST', '/im/v1/messages', { a: 1 }, { receive_id_type: 'chat_id' });
    expect(seen[0].url).toBe('https://api.example.com/v5/im/v1/messages?receive_id_type=chat_id');
  });

  it('lets the manifest read the kind of a failure from the reply body', async () => {
    const { fetch } = fake(() => json({ code: 99991400, msg: 'too many' }, 400));
    expect((await failure(createConnectorHttp(coded(), TOKEN, fetch).getJson('/im/v1/chats'))).kind).toBe('rate_limited');
    const plain = fake(() => json({ code: 1 }, 400));
    expect((await failure(createConnectorHttp(coded(), TOKEN, plain.fetch).getJson('/im/v1/chats'))).kind).toBe('invalid');
  });

  it('a read whose body says the token expired gets a fresh token once', async () => {
    const tokens: boolean[] = [];
    const { fetch, seen } = fake(() => json({ code: 99991663 }, 400));
    const http = createRefreshingHttp(coded(), async fresh => {
      tokens.push(fresh);
      return `t-${tokens.length}`;
    }, fetch);
    expect((await failure(http.getJson('/im/v1/chats'))).kind).toBe('needs_reauth');
    expect(seen).toHaveLength(2);
    expect(tokens).toEqual([false, true]);
  });

  it('a write refused with a coded 400 is a definite failure, and an unreadable 5xx body stays uncertain', async () => {
    const refused = fake(() => json({ code: 99991400 }, 400));
    expect((await failure(createConnectorHttp(coded(), TOKEN, refused.fetch).sendJson('POST', '/im/v1/messages', {}))).kind)
      .toBe('rate_limited');
    // A 5xx write may have landed whatever its body claims; only rate limiting stays a definite refusal.
    const claimed = fake(() => json({ code: 1 }, 500));
    const claiming: ConnectorManifest = { ...coded(), errorKind: () => 'invalid' };
    expect((await failure(createConnectorHttp(claiming, TOKEN, claimed.fetch).sendJson('POST', '/im/v1/messages', {}))).kind)
      .toBe('uncertain');
    const broken = fake(() => new Response('<html>', { status: 502, headers: { 'content-type': 'text/html' } }));
    expect((await failure(createConnectorHttp(coded(), TOKEN, broken.fetch).sendJson('POST', '/im/v1/messages', {}))).kind)
      .toBe('uncertain');
  });
});
