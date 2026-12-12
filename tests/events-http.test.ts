import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { openApplication, type Application } from '../src/app/bootstrap.js';
import { createHttpServer } from '../src/api/routes.js';
import type { ProductEvent } from '../src/contracts/events.js';

interface SseFrame {
  id?: string;
  event?: string;
  data?: string;
  raw: string;
}

async function readSseFrames(response: Response, count: number, timeoutMs = 5000): Promise<SseFrame[]> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const results: SseFrame[] = [];

  const timer = setTimeout(() => {
    reader.cancel();
  }, timeoutMs);

  try {
    while (results.length < count) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop()!;
      for (const block of blocks) {
        if (!block.trim()) continue;
        const frame: SseFrame = { raw: block };
        for (const line of block.split('\n')) {
          if (line.startsWith('id: ')) {
            frame.id = line.slice(4).trim();
          } else if (line.startsWith('event: ')) {
            frame.event = line.slice(7).trim();
          } else if (line.startsWith('data: ')) {
            frame.data = line.slice(6);
          }
        }
        results.push(frame);
        if (results.length >= count) break;
      }
    }
  } finally {
    clearTimeout(timer);
    await reader.cancel();
  }
  return results;
}

let dir: string;
let app: Application;
let server: Awaited<ReturnType<typeof createHttpServer>>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-events-http-'));
  app = await openApplication({ dataDir: dir, delayMs: 1, testSimulation: true });
  server = await createHttpServer(app);
});

afterEach(async () => {
  await server?.close();
  await app?.close();
  if (dir) {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a workspace change between the first status read and opening the stream is delivered without old tasks', async () => {
  await server.listen({ host: '127.0.0.1', port: 0 });
  const port = (server.server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const latest = app.store.latestEventSeq();
  const status = await (await fetch(`${base}/api/devices/status`)).json();
  expect(status.eventCursor).toBe(latest);
  app.store.put('bot', 'between', { botId: 'between', name: 'Between' });
  const changed = app.store.latestEventSeq();
  expect(changed).toBeGreaterThan(latest);
  const res = await fetch(`${base}/api/events?after=${status.eventCursor}`);
  const [frame] = await readSseFrames(res, 1);
  const events = JSON.parse(frame.data!) as ProductEvent[];
  expect(events.map(e => e.seq)).toEqual([changed]);
});

test('events stream delivers writes after the cursor', async () => {
  await server.listen({ host: '127.0.0.1', port: 0 });
  const port = (server.server.address() as AddressInfo).port;
  const bot = app.bots.list()[0];
  const latest = app.store.latestEventSeq();
  const res = await fetch(`http://127.0.0.1:${port}/api/events?after=${latest}`);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');

  app.tasks.send(bot.botId, '测试消息', 'req-event-1');
  const frames = await readSseFrames(res, 1);

  expect(frames).toHaveLength(1);
  expect(frames[0].event).toBe('events');
  expect(frames[0].id).toBeDefined();

  const events = JSON.parse(frames[0].data!) as ProductEvent[];
  expect(events.some(e => e.type === 'message.created')).toBe(true);
  expect(frames[0].id).toBe(String(events[events.length - 1].seq));
});

test('Last-Event-ID resumes without gaps', async () => {
  await server.listen({ host: '127.0.0.1', port: 0 });
  const port = (server.server.address() as AddressInfo).port;

  app.store.put('bot', 'bot-resume-1', { botId: 'bot-resume-1', name: 'Resume Bot 1' });
  const seq1 = app.store.latestEventSeq();
  app.store.put('bot', 'bot-resume-2', { botId: 'bot-resume-2', name: 'Resume Bot 2' });
  const seq2 = app.store.latestEventSeq();

  const res = await fetch(`http://127.0.0.1:${port}/api/events`, {
    headers: { 'Last-Event-ID': String(seq1) },
  });
  expect(res.status).toBe(200);

  const frames = await readSseFrames(res, 1);
  expect(frames).toHaveLength(1);
  expect(frames[0].event).toBe('events');

  const events = JSON.parse(frames[0].data!) as ProductEvent[];
  expect(events[0].seq).toBe(seq2);
  expect(events.every(e => e.seq > seq1)).toBe(true);
});

test('stale cursor receives reset', async () => {
  await server.listen({ host: '127.0.0.1', port: 0 });
  const port = (server.server.address() as AddressInfo).port;

  app.store.transaction(() => {
    for (let i = 1; i <= 5; i++) {
      app.store.appendEvent({
        type: 'settings.updated',
        data: { count: i },
      });
    }
  });

  app.store.db.prepare('DELETE FROM events WHERE seq <= 3').run();
  expect(app.store.minEventSeq()).toBe(4);

  const res = await fetch(`http://127.0.0.1:${port}/api/events?after=1`);
  expect(res.status).toBe(200);

  const frames = await readSseFrames(res, 1);
  expect(frames).toHaveLength(1);
  expect(frames[0].event).toBe('reset');

  const data = JSON.parse(frames[0].data!) as { latest: number };
  expect(data.latest).toBe(app.store.latestEventSeq());
  expect(frames[0].id).toBe(String(data.latest));
});

test('after restoring an older workspace, a future Last-Event-ID resets and subsequent writes are delivered', async () => {
  await server.listen({ host: '127.0.0.1', port: 0 });
  const port = (server.server.address() as AddressInfo).port;
  const latest = app.store.latestEventSeq();
  const res = await fetch(`http://127.0.0.1:${port}/api/events?after=${latest}`, {
    headers: { 'Last-Event-ID': String(latest + 99) },
  });
  const seq = app.store.appendEvent({ type: 'settings.updated', data: {} });
  const [reset, next] = await readSseFrames(res, 2);
  expect(reset).toMatchObject({ event: 'reset', id: String(latest), data: JSON.stringify({ latest }) });
  expect(next).toMatchObject({ event: 'events', id: String(seq) });
  expect(JSON.parse(next.data!).map((event: ProductEvent) => event.seq)).toEqual([seq]);
});

test('unpaired LAN request is rejected', async () => {
  const lanDir = await mkdtemp(join(tmpdir(), 'dailybot-events-lan-'));
  const lanApp = await openApplication({ dataDir: lanDir, delayMs: 1, testSimulation: true });
  const lanServer = await createHttpServer(lanApp, {
    dataDir: lanDir,
    bindHost: '0.0.0.0',
    allowedHosts: ['192.168.1.8'],
  });

  try {
    const resHost = await lanServer.inject({
      method: 'GET',
      url: '/api/events',
      headers: { host: 'evil.example' },
    });
    expect(resHost.statusCode).toBe(403);

    const resPublic = await lanServer.inject({
      method: 'GET',
      url: '/api/events',
      headers: { host: '192.168.1.8:4317' },
      remoteAddress: '8.8.8.8',
    });
    expect(resPublic.statusCode).toBe(403);

    const resUnpaired = await lanServer.inject({
      method: 'GET',
      url: '/api/events',
      headers: { host: '192.168.1.8:4317' },
    });
    expect(resUnpaired.statusCode).toBe(401);
  } finally {
    await lanServer.close();
    await lanApp.close();
    await rm(lanDir, { recursive: true, force: true });
  }
});
