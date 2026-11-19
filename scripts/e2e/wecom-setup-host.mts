import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { createHttpServer } from '../../src/api/routes.js';
import { openApplication } from '../../src/app/bootstrap.js';
import type { ConnectorFetch } from '../../src/connectors/framework/http.js';
import { managedWecomFixture } from '../../tests/fixtures/wecom/managed-cli.js';

const input = process.argv[2];
assert(input, 'WeCom setup fixture needs an isolated data directory');
const dir = await realpath(input);
assert.equal(dirname(dir), await realpath(tmpdir()));
assert(basename(dir).startsWith('dailybot-e2e-'));
const fixture = await managedWecomFixture(dir);
let releaseDownload!: () => void;
const downloadReady = new Promise<void>(resolve => { releaseDownload = resolve; });
const connectorFetch: ConnectorFetch = async (url, options) => {
  const response = await fixture.fetcher(url, options);
  const bytes = new Uint8Array(await response.arrayBuffer());
  let cancelled = false;
  return new Response(new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(bytes.subarray(0, 1));
      void downloadReady.then(() => {
        if (cancelled) return;
        stream.enqueue(bytes.subarray(1));
        stream.close();
      });
    },
    cancel() { cancelled = true; },
  }));
};
const app = await openApplication({ dataDir: dir, testSimulation: true, connectorFetch, testWecomCliRelease: fixture.release });
const server = await createHttpServer(app);
server.get('/__e2e/wecom-downloads', () => ({ count: fixture.requests.length }));
server.post('/__e2e/wecom-downloads/release', () => {
  releaseDownload();
  return { ok: true };
});
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT) });

async function close(): Promise<void> {
  await Promise.all([server.close(), app.connectors.close()]);
  await app.close();
  process.exit(0);
}
process.once('SIGTERM', () => void close());
process.once('SIGINT', () => void close());
