import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { openApplication } from '../../src/app/bootstrap.js';
import { createHttpServer } from '../../src/api/routes.js';

// A host whose simulated work takes long enough to photograph a running task. Evidence only; never the user's data.
// Usage: node --import tsx scripts/e2e/slow-host.mts <temp data dir> [delay ms]
const dir = resolve(process.argv[2] ?? '');
if (!process.argv[2] || dir.startsWith(join(homedir(), 'Library', 'Application Support', 'Dailybot'))) {
  console.error('slow-host.mts 只能使用临时目录');
  process.exit(2);
}
const app = await openApplication({ dataDir: dir, delayMs: Number(process.argv[3] ?? 20_000) });
const server = await createHttpServer(app, { dataDir: dir });
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT ?? 4391) });
process.on('SIGTERM', () => void server.close().then(() => app.close()));
