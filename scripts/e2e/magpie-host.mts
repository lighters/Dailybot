// Synthetic loopback gateway; product HTTP, ModelService, Pi runtime and request ledger remain real.
import { realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, relative, sep } from 'node:path';
import { openApplication } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';

const dataDir = process.argv[2];
if (!dataDir) throw new Error('Expected an isolated dailybot-e2e-* directory');
const actualDir = await realpath(dataDir);
const temporaryRoot = await realpath(tmpdir());
const withinTemporaryRoot = relative(temporaryRoot, actualDir);
if (!basename(actualDir).startsWith('dailybot-e2e-') || !withinTemporaryRoot
  || withinTemporaryRoot === '..' || withinTemporaryRoot.startsWith(`..${sep}`) || isAbsolute(withinTemporaryRoot)) {
  throw new Error('Magpie fixture requires a temporary dailybot-e2e-* directory');
}
const KEY = 'synthetic-magpie-e2e-key';
const MODEL = 'fixture/chat';
const STRONG_MODEL = 'fixture/strong-reasoning-model-with-long-context';
const REPLY = 'Magpie 离线合成验收完成：已核对三项工作，标记 MAGPIE_E2E_OK。';
const MODES = ['ok', 'bad-catalog', 'unauthorized', 'offline'] as const;
type Mode = (typeof MODES)[number];
let mode: Mode = 'ok';
const counters = { hello: 0, models: 0, completions: 0, unexpected: 0 };
const gateway = createServer((request, response) => {
  const path = request.url;
  if (path === '/api/hello') counters.hello += 1;
  else if (path === '/v1/models') counters.models += 1;
  else if (path === '/v1/chat/completions') counters.completions += 1;
  else counters.unexpected += 1;
  if (mode === 'offline') {
    request.socket.destroy();
    return;
  }
  if (mode === 'unauthorized' || request.headers.authorization !== `Bearer ${KEY}`) {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'Synthetic gateway rejected authorization' }));
    return;
  }
  if (request.method === 'POST' && path === '/v1/chat/completions') {
    request.resume();
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const shared = { id: 'fixture-completion', object: 'chat.completion.chunk', created: 1, model: MODEL };
    for (const chunk of [
      { choices: [{ index: 0, delta: { role: 'assistant', content: REPLY }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 32, completion_tokens: 24, total_tokens: 56 } },
    ]) response.write(`data: ${JSON.stringify({ ...shared, ...chunk })}\n\n`);
    response.end('data: [DONE]\n\n');
    return;
  }
  response.setHeader('content-type', 'application/json');
  if (request.method === 'GET' && path === '/api/hello') {
    response.end(JSON.stringify({ name: 'magpie', version: 'fixture' }));
  } else if (request.method === 'GET' && path === '/v1/models') {
    response.end(mode === 'bad-catalog' ? '{synthetic-bad-json' : JSON.stringify({ data: [
      {
        id: MODEL, display_name: 'Magpie 离线验收模型', context_window: 32768,
        max_output_tokens: 4096, reasoning: false, tool_call: true, pricing: { completion: '0.000005' },
      },
      { id: STRONG_MODEL, reasoning: true, tool_call: true },
    ] }));
  } else {
    response.statusCode = 404;
    response.end(JSON.stringify({ error: 'Unknown fixture endpoint' }));
  }
});
await new Promise<void>((accept, reject) => {
  gateway.once('error', reject);
  gateway.listen(0, '127.0.0.1', accept);
});
const fakeURL = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1`;
try {
  const app = await openApplication({ dataDir: actualDir, delayMs: 1 });
  const server = await createHttpServer(app);
  server.get('/__e2e/magpie', async () => ({
    fakeURL, mode, counters: { ...counters }, reply: REPLY, strongModel: STRONG_MODEL,
    liveCalls: app.metrics().liveRequests,
    calls: app.store.db.prepare('SELECT provider, model_id, status FROM calls ORDER BY rowid').all(),
  }));
  server.post<{ Body: { mode: string } }>('/__e2e/magpie/control', async (request, reply) => {
    const selected = MODES.find(candidate => candidate === request.body?.mode);
    if (!selected) return reply.code(400).send({ error: 'Unknown synthetic gateway mode' });
    mode = selected;
    return { mode };
  });
  await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT ?? '4391') });
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    try {
      await server.close();
      await app.close();
    } finally {
      gateway.closeAllConnections();
      await new Promise<void>((accept, reject) => gateway.close(error => error ? reject(error) : accept()));
    }
  };
  process.once('SIGTERM', () => { void close(); });
  process.once('SIGINT', () => { void close(); });
} catch (error) {
  gateway.closeAllConnections();
  gateway.close();
  throw error;
}
