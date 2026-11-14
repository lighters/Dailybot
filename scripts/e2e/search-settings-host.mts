import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { createHttpServer } from '../../src/api/routes.js';
import { openApplication } from '../../src/app/bootstrap.js';

// Isolated host for Settings → 联网搜索 scenarios: clears DAILYBOT_SEARCH_PROVIDER so the UI does not show the
// overridden-by-env lock, while blocking any outbound searchFetch. Never touches user data.
const dir = realpathSync(resolve(process.argv[2] ?? '.'));
const inside = relative(realpathSync(tmpdir()), dir);
if (!process.argv[2] || !inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
  console.error('search-settings-host.mts 只能使用临时目录');
  process.exit(2);
}
delete process.env.DAILYBOT_SEARCH_PROVIDER;
const app = await openApplication({
  dataDir: dir,
  delayMs: 1,
  searchFetch: () => Promise.reject(new Error('offline e2e search host')),
});
const server = await createHttpServer(app, { dataDir: dir });
const shutdown = () => void server.close().then(() => app.close()).then(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
await server.listen({ host: '127.0.0.1', port: Number(process.env.DAILYBOT_PORT ?? 4391) });
