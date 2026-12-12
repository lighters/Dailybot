import Fastify from 'fastify';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { registerWebFiles } from '../src/api/web-assets.js';

const app = Fastify();
const script = 'export const label = "交办任务";\n'.repeat(200);
const url = '/assets/index-0123wS_a.js';
let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dailybot-static-'));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'index.html'), '<p>Dailybot</p>');
  await writeFile(join(root, url), script);
  await writeFile(join(root, url + '.gz'), gzipSync(script));
  await writeFile(join(root, 'assets/small-T12wc8Yw.css'), '.task{}');
  app.get('/api/test', async () => ({ text: 'ok' }));
  await registerWebFiles(app, root);
});
afterAll(async () => {
  await app.close();
  if (root) await rm(root, { recursive: true, force: true });
});

test('built scripts negotiate gzip, keep the original type and validate the matching representation', async () => {
  const headers = { 'accept-encoding': 'br, gzip, deflate' };
  const packed = await app.inject({ url: url + '?v=3', headers });
  expect(packed.statusCode).toBe(200);
  expect(packed.headers).toMatchObject({
    'content-encoding': 'gzip', 'content-type': expect.stringContaining('javascript'),
    'cache-control': expect.stringContaining('immutable'), vary: 'Accept-Encoding',
  });
  expect(gunzipSync(packed.rawPayload).toString()).toBe(script);
  const head = await app.inject({ url, method: 'HEAD', headers });
  expect(head.headers['content-length']).toBe(String(packed.rawPayload.length));
  expect(head.body).toBe('');
  const match = { 'if-none-match': String(packed.headers.etag) };
  const fresh = await app.inject({ url, headers: { ...headers, ...match } });
  expect(fresh.statusCode).toBe(304);
  expect(fresh.headers.vary).toBe('Accept-Encoding');
  expect((await app.inject({ url, headers: match })).body).toBe(script);
});

test.each(['identity', 'gzip;q=0', 'br, gzip;q=0, *', 'br'])('keep the original script for %s', async encoding => {
  const raw = await app.inject({ url, headers: { 'accept-encoding': encoding } });
  expect(raw.headers['content-encoding']).toBeUndefined();
  expect(raw.headers.vary).toBe('Accept-Encoding');
  expect(raw.body).toBe(script);
});

test('an old build without siblings still loads and app data, HTML and fallbacks stay outside the asset cache', async () => {
  const headers = { 'accept-encoding': 'gzip' };
  expect((await app.inject({ url: '/assets/small-T12wc8Yw.css', headers })).body).toBe('.task{}');
  for (const path of ['/', '/settings', '/assets/missing.js', '/api/test', '/api/unknown']) {
    const response = await app.inject({ url: path, headers });
    expect(String(response.headers['cache-control'])).not.toContain('immutable');
    expect(response.headers['content-encoding']).toBeUndefined();
    if (path === '/api/test') expect(response.json()).toEqual({ text: 'ok' });
    else if (path === '/api/unknown') expect(response.statusCode).toBe(404);
    else expect(response.body).toBe('<p>Dailybot</p>');
  }
});
