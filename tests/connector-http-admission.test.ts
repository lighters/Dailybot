import { describe, expect, it } from 'vitest';
import { ConnectorError, type ConnectorManifest } from '../src/connectors/framework/contract.js';
import { createConnectorHttp, createRefreshingHttp, type ConnectorFetch } from '../src/connectors/framework/http.js';

const manifest: ConnectorManifest = {
  id: 'synthetic', name: 'Synthetic', description: '', version: 1, apiBase: 'https://synthetic.test',
  auth: {
    kind: 'token', fields: [], tokenField: 'token', tokenUrl: '', scopesHint: '',
    placement: { kind: 'header', name: 'Authorization', prefix: 'Bearer ' },
  },
  queryPaths: ['/query'],
  resource: { kind: 'chat', label: 'Chat' },
};

const refused = () => { throw new ConnectorError('forbidden', 'Synthetic dispatch refused'); };

describe('connector dispatch admission', () => {
  it('checks GET and POST queries as reads and a mutation as a write', async () => {
    const checked: boolean[] = [];
    const fetcher: ConnectorFetch = async () => Response.json({});
    const http = createConnectorHttp(manifest, 'synthetic-token', fetcher, write => { checked.push(write); });
    await http.getJson('/read');
    await http.postJson('/query', {});
    await http.sendJson('PATCH', '/write', {});
    expect(checked).toEqual([false, false, true]);
  });

  it('keeps a trusted pre-dispatch refusal definite and never invokes the network', async () => {
    let requests = 0;
    const http = createConnectorHttp(manifest, 'synthetic-token', async () => {
      requests++;
      return Response.json({});
    }, refused);
    await expect(http.sendJson('POST', '/write', {})).rejects.toMatchObject({ kind: 'forbidden' });
    expect(requests).toBe(0);
  });

  it.each(['get', 'post'] as const)('rechecks each %s query attempt after a token refresh as a read', async method => {
    const checked: boolean[] = [];
    let requests = 0;
    const http = createRefreshingHttp(manifest, async () => 'synthetic-token', async () => {
      requests++;
      return Response.json({}, { status: requests === 1 ? 401 : 200 });
    }, write => { checked.push(write); });
    if (method === 'get') await http.getJson('/query');
    else await http.postJson('/query', {});
    expect(requests).toBe(2);
    expect(checked).toEqual([false, false]);
  });

  it('checks admission when write token preparation rejects before any dispatch', async () => {
    let requests = 0;
    const http = createRefreshingHttp(manifest, async () => {
      throw new ConnectorError('unavailable', 'Synthetic stale exchange');
    }, async () => {
      requests++;
      return Response.json({});
    }, refused);
    await expect(http.sendJson('POST', '/write', {})).rejects.toMatchObject({ kind: 'forbidden' });
    expect(requests).toBe(0);
  });

  it('keeps a network failure after admitted dispatch uncertain', async () => {
    const checked: boolean[] = [];
    let requests = 0;
    const http = createConnectorHttp(manifest, 'synthetic-token', async () => {
      requests++;
      throw new Error('Synthetic lost reply');
    }, write => { checked.push(write); });
    await expect(http.sendJson('POST', '/write', {})).rejects.toMatchObject({ kind: 'uncertain' });
    expect(requests).toBe(1);
    expect(checked).toEqual([true]);
  });
});
