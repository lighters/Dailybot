import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isPublicAddress,
  htmlToText,
  fetchPublicPage,
} from '../src/connectors/web-fetch.js';
import { ProductStore } from '../src/storage/product-store.js';
import { BotService } from '../src/bots/service.js';
import { TaskService } from '../src/tasks/service.js';
import { BotCapabilityService } from '../src/bots/capabilities.js';
import { WebCapability, type WebEvidence } from '../src/capabilities/web.js';

type DnsLookup = typeof import('node:dns').lookup;
function fakeLookup(
  addresses: { address: string; family: number }[]
): DnsLookup {
  const fn = (
    _h: unknown,
    _o: unknown,
    cb: (err: Error | null, res: unknown) => void
  ) => {
    cb(null, addresses);
  };
  return fn as DnsLookup;
}

describe('web-fetch connector and capability', () => {
  let tempDir: string;
  let server: http.Server;
  let serverPort: number;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dailybot-web-test-'));
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>(res => server.close(() => res()));
    }
    await rm(tempDir, { recursive: true, force: true });
  });

  it('isPublicAddress table correctly validates addresses', () => {
    // Public IPv4
    expect(isPublicAddress('8.8.8.8', 4)).toBe(true);
    expect(isPublicAddress('1.1.1.1', 4)).toBe(true);
    expect(isPublicAddress('93.184.216.34', 4)).toBe(true);
    expect(isPublicAddress('172.32.0.1', 4)).toBe(true);
    expect(isPublicAddress('100.128.0.1', 4)).toBe(true);

    // Private / Reserved IPv4
    expect(isPublicAddress('0.0.0.0', 4)).toBe(false);
    expect(isPublicAddress('0.1.2.3', 4)).toBe(false);
    expect(isPublicAddress('10.0.0.1', 4)).toBe(false);
    expect(isPublicAddress('10.255.255.255', 4)).toBe(false);
    expect(isPublicAddress('100.64.0.1', 4)).toBe(false);
    expect(isPublicAddress('100.127.255.255', 4)).toBe(false);
    expect(isPublicAddress('127.0.0.1', 4)).toBe(false);
    expect(isPublicAddress('127.1.2.3', 4)).toBe(false);
    expect(isPublicAddress('169.254.169.254', 4)).toBe(false);
    expect(isPublicAddress('172.16.0.1', 4)).toBe(false);
    expect(isPublicAddress('172.31.255.255', 4)).toBe(false);
    expect(isPublicAddress('192.168.0.1', 4)).toBe(false);
    expect(isPublicAddress('192.168.1.1', 4)).toBe(false);
    expect(isPublicAddress('198.18.0.1', 4)).toBe(false);
    expect(isPublicAddress('198.19.255.255', 4)).toBe(false);
    expect(isPublicAddress('224.0.0.1', 4)).toBe(false);
    expect(isPublicAddress('240.0.0.1', 4)).toBe(false);
    expect(isPublicAddress('255.255.255.255', 4)).toBe(false);

    // Public IPv6
    expect(isPublicAddress('2606:4700::1111', 6)).toBe(true);
    expect(isPublicAddress('2001:4860:4860::8888', 6)).toBe(true);

    // Private / Reserved IPv6
    expect(isPublicAddress('::', 6)).toBe(false);
    expect(isPublicAddress('::1', 6)).toBe(false);
    expect(isPublicAddress('fc00::1', 6)).toBe(false);
    expect(isPublicAddress('fd12:3456:789a::1', 6)).toBe(false);
    expect(isPublicAddress('fe80::1', 6)).toBe(false);
    expect(isPublicAddress('fe80::200:5aee:feaa:20a2', 6)).toBe(false);
    expect(isPublicAddress('ff02::1', 6)).toBe(false);
    expect(isPublicAddress('::ffff:127.0.0.1', 6)).toBe(false);
    expect(isPublicAddress('::ffff:10.0.0.1', 6)).toBe(false);
    expect(isPublicAddress('::ffff:169.254.169.254', 6)).toBe(false);
    expect(isPublicAddress('::ffff:8.8.8.8', 6)).toBe(true);
  });

  it('does not count a page title as evidence of a body', () => {
    for (const html of ['<head><title>登录</title></head><body></body>', '<title>登录</title><script>load()</script>']) {
      expect(htmlToText(html)).toEqual({ title: '登录', text: '' });
    }
    expect(htmlToText('<head><title>标题</title></head><body>事实</body>').text).toBe('事实');
  });

  it('htmlToText extracts title, strips scripts/styles and decodes entities', () => {
    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>Test Page &amp; Article</title>
          <script>console.log("ignore me");</script>
          <style>body { color: red; }</style>
        </head>
        <body>
          <h1>Headline &lt;1&gt;</h1>
          <p>Paragraph with &quot;quotes&#39; and &nbsp; spaces.</p>
          <div>First block</div>
          <div>Second block with &#x4e2d;&#x6587; and &#26085;&#26412;</div>
        </body>
      </html>
    `;
    const res = htmlToText(html);
    expect(res.title).toBe('Test Page & Article');
    expect(res.text).toContain('Headline <1>');
    expect(res.text).toContain('Paragraph with "quotes\' and spaces.');
    expect(res.text).toContain('First block');
    expect(res.text).toContain('Second block with 中文 and 日本');
    expect(res.text).not.toContain('console.log');
    expect(res.text).not.toContain('color: red');
  });

  it('fetches html, extracts title and truncates text', async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      const longBody = 'A'.repeat(9000);
      res.end(`<html><head><title>Long Page</title></head><body>${longBody}</body></html>`);
    });
    await new Promise<void>(res => server.listen(0, '127.0.0.1', () => res()));
    serverPort = (server.address() as AddressInfo).port;

    const mockLookup = fakeLookup([{ address: '127.0.0.1', family: 4 }]);

    const fetchRes = await fetchPublicPage(`http://public-test.org:${serverPort}/page`, {
      lookup: mockLookup,
      allowedPorts: [serverPort],
      allowedAddresses: ['127.0.0.1'],
    });
    expect(fetchRes.status).toBe(200);
    expect(fetchRes.title).toBe('Long Page');
    expect(fetchRes.truncated).toBe(true);
    expect(fetchRes.text.length).toBe(8000);
  });

  it('rejects redirects and rebinding to private addresses', async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { location: `http://rebind-test.org:${serverPort}/internal` });
        res.end();
      } else {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('internal secret');
      }
    });
    await new Promise<void>(res => server.listen(0, '127.0.0.1', () => res()));
    serverPort = (server.address() as AddressInfo).port;

    let lookupCount = 0;
    const rebindFn = (
      _h: unknown,
      _o: unknown,
      cb: (err: Error | null, res: unknown) => void
    ) => {
      lookupCount++;
      if (lookupCount === 1) {
        cb(null, [{ address: '127.0.0.1', family: 4 }]);
      } else {
        cb(null, [{ address: '10.0.0.5', family: 4 }]);
      }
    };
    const rebindLookup = rebindFn as DnsLookup;

    await expect(
      fetchPublicPage(`http://rebind-test.org:${serverPort}/start`, {
        lookup: rebindLookup,
        allowedPorts: [serverPort],
        allowedAddresses: ['127.0.0.1'],
      })
    ).rejects.toThrow('禁止访问私有或保留网络地址');
  });

  it('refuses a private address written as an IP literal, which skips the DNS lookup', async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('LOCAL SECRET');
    });
    await new Promise<void>(res => server.listen(0, '127.0.0.1', () => res()));
    serverPort = (server.address() as AddressInfo).port;
    await expect(fetchPublicPage(`http://127.0.0.1:${serverPort}/`, { allowedPorts: [serverPort] }))
      .rejects.toThrow('禁止访问私有或保留网络地址: 127.0.0.1');
    await expect(fetchPublicPage('http://[::1]/', {})).rejects.toThrow('禁止访问私有或保留网络地址: ::1');
    await expect(fetchPublicPage('http://192.168.1.1/', {})).rejects.toThrow('禁止访问私有或保留网络地址: 192.168.1.1');
  });

  it('rejects oversize bodies, binary content types and non-http schemes', async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/binary') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      } else if (req.url === '/huge') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('X'.repeat(5000));
      }
    });
    await new Promise<void>(res => server.listen(0, '127.0.0.1', () => res()));
    serverPort = (server.address() as AddressInfo).port;

    const mockLookup = fakeLookup([{ address: '127.0.0.1', family: 4 }]);

    await expect(
      fetchPublicPage('ftp://public-test.org/file.txt', { lookup: mockLookup })
    ).rejects.toThrow('不支持的协议');

    await expect(
      fetchPublicPage(`http://public-test.org:${serverPort}/binary`, {
        lookup: mockLookup,
        allowedPorts: [serverPort],
        allowedAddresses: ['127.0.0.1'],
      })
    ).rejects.toThrow('不支持的内容类型');

    await expect(
      fetchPublicPage(`http://public-test.org:${serverPort}/huge`, {
        lookup: mockLookup,
        allowedPorts: [serverPort],
        allowedAddresses: ['127.0.0.1'],
        maxBytes: 1000,
      })
    ).rejects.toThrow('网页内容超出大小限制');
  });

  it('capability blocks when web is off, revoked mid-task, or over the per-task cap', async () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const caps = new BotCapabilityService(store, bots);
    const { bot } = bots.create({ name: 'WebBot', purpose: 'Research' }, 'req-1');
    const tasks = new TaskService(store, bots, 10, 0, undefined, caps);

    caps.update(bot.botId, 0, { web: false });
    const taskRecord1 = tasks.send(bot.botId, 'fetch something', 'req-send-1');
    const fakeFetcher = async () => ({
      finalUrl: 'http://example.com/page',
      status: 200,
      contentType: 'text/html',
      title: 'Example',
      text: 'Hello World',
      truncated: false,
    });
    const webCap = new WebCapability(store, tasks, bots, caps, fakeFetcher);

    await expect(
      webCap.invoke('web.fetch', { url: 'http://example.com/page' }, taskRecord1.runId)
    ).rejects.toThrow();

    caps.update(bot.botId, 1, { web: true });

    const taskRecord2 = tasks.send(bot.botId, 'fetch with web enabled', 'req-send-2');
    const result = await webCap.invoke(
      'web.fetch',
      { url: 'http://example.com/page' },
      taskRecord2.runId
    );
    expect(result.evidenceRefs.length).toBe(1);
    expect((result.value as { title: string }).title).toBe('Example');

    caps.update(bot.botId, 2, { web: false });
    await expect(
      webCap.invoke('web.fetch', { url: 'http://example.com/page' }, taskRecord2.runId)
    ).rejects.toThrow();

    caps.update(bot.botId, 3, { web: true });
    const taskRecord3 = tasks.send(bot.botId, 'fetch multiple', 'req-send-3');
    for (let i = 0; i < 8; i++) {
      await webCap.invoke(
        'web.fetch',
        { url: `http://example.com/page${i}` },
        taskRecord3.runId
      );
    }
    await expect(
      webCap.invoke(
        'web.fetch',
        { url: 'http://example.com/page9' },
        taskRecord3.runId
      )
    ).rejects.toThrow();
  });

  it('evidence is deduplicated on replay', async () => {
    const store = new ProductStore(join(tempDir, 'product.sqlite'));
    const bots = new BotService(store);
    const caps = new BotCapabilityService(store, bots);
    const { bot } = bots.create({ name: 'WebBot', purpose: 'Research' }, 'req-1');
    caps.update(bot.botId, 0, { web: true });
    const tasks = new TaskService(store, bots, 10, 0, undefined, caps);
    const task = tasks.send(bot.botId, 'read page', 'req-send');

    const fakeFetcher = async () => ({
      finalUrl: 'http://example.com/page',
      status: 200,
      contentType: 'text/html',
      title: 'Deduplicated Title',
      text: 'Identical content',
      truncated: false,
    });
    const webCap = new WebCapability(store, tasks, bots, caps, fakeFetcher);

    const call1 = await webCap.invoke('web.fetch', { url: 'http://example.com/page' }, task.runId);
    const call2 = await webCap.invoke('web.fetch', { url: 'http://example.com/page' }, task.runId);

    expect(call1.evidenceRefs).toEqual(call2.evidenceRefs);
    const evidenceList = store.listWhere<WebEvidence>(
      'web-evidence',
      { botId: task.botId }
    );
    expect(evidenceList.length).toBe(1);
    expect(evidenceList[0].evidenceId).toBe(call1.evidenceRefs[0]);
  });
});
