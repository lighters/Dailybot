import { expect, test } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { curlFetch, authFetch } from '../src/models/transport.js';
test('system transport sends headers/body through pipes and streams a response before completion', async () => {
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    expect(req.headers.authorization).toBe('Bearer fixture'); expect(body).toBe('{"test":true}');
    res.writeHead(200, { 'content-type':'text/event-stream' }); res.write('data: first\n\n');
    setTimeout(() => res.end('data: final\n\n'), 100);
  });
  await new Promise<void>(r => server.listen(0,'127.0.0.1',r));
  try {
    const port = (server.address() as {port:number}).port;
    const response = await curlFetch()(`http://127.0.0.1:${port}/`, { method:'POST',headers:{authorization:'Bearer fixture'},body:'{"test":true}' });
    expect(response.status).toBe(200); const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: first\n\n');
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: final\n\n');
    expect((await reader.read()).done).toBe(true);
  } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
});
test('curl uploads binary bodies intact across pipe writes, including an empty POST', async () => {
  const received: Buffer[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push(Buffer.concat(chunks));
    res.writeHead(204).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const binary = Uint8Array.from({ length: 256 * 1024 }, (_, index) => index % 256);
    for (const body of [binary, new Uint8Array(0)]) {
      const response = await curlFetch()(`http://127.0.0.1:${port}/`, { method: 'POST', body });
      expect(response.status).toBe(204);
    }
    expect(received).toHaveLength(2);
    expect(received[0].equals(binary)).toBe(true);
    expect(received[1]).toHaveLength(0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('transport rejects non-HTTPS remote URLs and pre-aborted requests without spawning', async () => {
  await expect(curlFetch()('http://example.com')).rejects.toMatchObject({code:'HTTPS_REQUIRED'});
  await expect(curlFetch()('https://example.com',{signal:AbortSignal.abort()})).rejects.toBeDefined();
});
test('cancelling an unread error body closes the upstream with response bytes already buffered', async () => {
  let upstreamClosed!: () => void;
  const closed = new Promise<void>(resolve => { upstreamClosed = resolve; });
  const server = createServer((_req, res) => {
    res.once('close', upstreamClosed);
    res.writeHead(401).write(Buffer.alloc(128 * 1024));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const port = (server.address() as { port: number }).port;
    const response = await curlFetch()(`http://127.0.0.1:${port}/`);
    expect(response.status).toBe(401);
    await response.body!.cancel();
    await closed;
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('abort after headers interrupts body rather than returning a successful truncated reply', async () => {
  const server = createServer((_req,res) => { res.writeHead(200); res.write('partial'); });
  await new Promise<void>(r => server.listen(0,'127.0.0.1',r));
  try {
    const port = (server.address() as {port:number}).port, controller = new AbortController();
    const response = await curlFetch()(`http://127.0.0.1:${port}/`,{signal:controller.signal});
    controller.abort(); await expect(response.text()).rejects.toMatchObject({code:'ABORTED'});
  } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
});
test('abort while awaiting request body prevents dispatch', async () => {
  const controller = new AbortController();
  let release!: () => void;
  const body = new ReadableStream<Uint8Array>({ start(c) { release = () => c.close(); } });
  const request = new Request('https://example.com', {method:'POST',body,signal:controller.signal,duplex:'half'} as RequestInit);
  const pending = curlFetch()(request); controller.abort(); release();
  await expect(pending).rejects.toBeDefined();
});

test('auth routing applies only to exact OpenAI token POST and keeps all other requests native', async()=>{
 const used:string[]=[];const native:typeof fetch=async()=>{used.push('native');return new Response('{}')},token:typeof fetch=async()=>{used.push('token');return new Response('{}')};
 const fetcher=authFetch(native,token);
 await fetcher('https://auth.openai.com/api/accounts/oauth/token',{method:'POST',body:'fixture'});
 await fetcher(new Request('https://auth.openai.com/api/accounts/oauth/token',{method:'POST',body:'fixture'}));
 await fetcher('https://auth.openai.com.evil.test/api/accounts/oauth/token',{method:'POST'});
 await fetcher('https://auth.openai.com/api/accounts/oauth/token');
 await fetcher('http://127.0.0.1:4317/');
 expect(used).toEqual(['token','token','native','native','native']);
});
