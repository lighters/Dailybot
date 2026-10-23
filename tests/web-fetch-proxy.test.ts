import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { fetchPublicPage } from '../src/connectors/web-fetch.js';

type DnsLookup = typeof import('node:dns').lookup;

function fakeLookup(addresses: { address: string; family: number }[]): DnsLookup {
  const fn = (_h: unknown, _o: unknown, cb: (err: Error | null, res: unknown) => void) => cb(null, addresses);
  return fn as DnsLookup;
}

// Surge / Clash in fake-IP mode answer every name from 198.18.0.0/15 and resolve the real address themselves.
const FAKE_IP = fakeLookup([{ address: '198.18.24.130', family: 4 }]);

describe('web_fetch behind a fake-IP system proxy', () => {
  let page: http.Server;
  let proxy: http.Server;
  let pagePort: number;
  let proxyUrl: string;
  let tunnels: string[];

  beforeEach(async () => {
    tunnels = [];
    page = http.createServer((req, res) => {
      if (req.url === '/moved') {
        res.writeHead(302, { location: 'http://docs.example.test/page' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Release notes</title></head><body>DeepSeek V4.1 Flash</body></html>');
    });
    await new Promise<void>(done => page.listen(0, '127.0.0.1', done));
    pagePort = (page.address() as AddressInfo).port;
    // Stands in for the user's proxy: it tunnels every CONNECT to the local page server.
    proxy = http.createServer();
    proxy.on('connect', (req, client) => {
      tunnels.push(req.url ?? '');
      const upstream = net.connect(pagePort, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on('error', () => client.destroy());
    });
    await new Promise<void>(done => proxy.listen(0, '127.0.0.1', done));
    proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    proxy.closeAllConnections?.();
    page.closeAllConnections?.();
    await new Promise<void>(done => proxy.close(() => done()));
    await new Promise<void>(done => page.close(() => done()));
  });

  it('reads a page through the loopback system proxy when DNS answers only with fake IPs', async () => {
    const result = await fetchPublicPage('http://news.example.test/notes', { lookup: FAKE_IP, proxy: proxyUrl });
    expect(result.status).toBe(200);
    expect(result.title).toBe('Release notes');
    expect(tunnels).toEqual(['news.example.test:80']);
  });

  it('follows a redirect through the proxy and names the host, never the fake address', async () => {
    const result = await fetchPublicPage('http://news.example.test/moved', { lookup: FAKE_IP, proxy: proxyUrl });
    expect(result.finalUrl).toBe('http://docs.example.test/page');
    expect(tunnels).toEqual(['news.example.test:80', 'docs.example.test:80']);
  });

  it('still refuses fake IPs without a proxy, and through a proxy that is not on this computer', async () => {
    await expect(fetchPublicPage('http://news.example.test/notes', { lookup: FAKE_IP }))
      .rejects.toThrow('禁止访问私有或保留网络地址');
    await expect(fetchPublicPage('http://news.example.test/notes', { lookup: FAKE_IP, proxy: 'http://10.0.0.5:8080' }))
      .rejects.toThrow('禁止访问私有或保留网络地址');
    expect(tunnels).toEqual([]);
  });

  it('refuses a fake-IP literal, and a name that also resolves to a private address', async () => {
    await expect(fetchPublicPage('http://198.18.24.130/notes', { proxy: proxyUrl }))
      .rejects.toThrow('禁止访问私有或保留网络地址');
    const mixed = fakeLookup([{ address: '198.18.24.130', family: 4 }, { address: '192.168.1.1', family: 4 }]);
    await expect(fetchPublicPage('http://router.example.test/', { lookup: mixed, proxy: proxyUrl }))
      .rejects.toThrow('禁止访问私有或保留网络地址');
    expect(tunnels).toEqual([]);
  });

  it('refuses names that only make sense on the local network, even through the proxy', async () => {
    const hosts = [
      'localhost', 'printer.local', 'intranet', 'nas.lan', 'box.home.arpa', 'svc.internal',
      // Security review: WHATWG URL keeps a trailing dot, and turns a full-width 。 into one.
      'localhost.', 'printer.local.', 'intranet.', 'metadata.google.internal.', 'router.lan%E3%80%82',
    ];
    for (const host of hosts) {
      await expect(fetchPublicPage(`http://${host}/`, { lookup: FAKE_IP, proxy: proxyUrl }))
        .rejects.toThrow('禁止访问本地网络');
    }
    expect(tunnels).toEqual([]);
  });

  it('reports a proxy that refuses the tunnel and leaves no connection open', async () => {
    const refusing = http.createServer();
    refusing.on('connect', (_req, client) => client.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
    await new Promise<void>(done => refusing.listen(0, '127.0.0.1', done));
    const url = `http://127.0.0.1:${(refusing.address() as AddressInfo).port}`;
    await expect(fetchPublicPage('http://news.example.test/notes', { lookup: FAKE_IP, proxy: url }))
      .rejects.toThrow('代理没有建立连接: 403');
    const open = () => new Promise<number>(done => refusing.getConnections((_e, count) => done(count)));
    await vi.waitFor(async () => expect(await open()).toBe(0));
    await new Promise<void>(done => refusing.close(() => done()));
  });
});
