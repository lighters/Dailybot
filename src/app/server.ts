import { resolve } from 'node:path';
import { openApplication } from './bootstrap.js';
import { createHttpServer } from '../api/routes.js';
import { configureNetwork } from '../models/network.js';
import { resolvePort, resolveTestSimulation } from './port.js';
const network = configureNetwork();
const dataDir = resolve(process.env.DAILYBOT_DATA_DIR ?? '.dailybot');
const port = resolvePort(process.argv, process.env);
const testSimulation = resolveTestSimulation(process.argv);
const app = await openApplication({ dataDir, listenPort: port, testSimulation });
const host = process.env.DAILYBOT_BIND_HOST ?? '127.0.0.1';
const allowedHosts = process.env.DAILYBOT_ALLOWED_HOSTS?.split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
const server = await createHttpServer(app, { dataDir, bindHost: host, allowedHosts }).catch(async error => { await app.close(); throw error; });
try { await server.listen({ host, port }); }
catch (error) { await app.close(); throw error; }
const mode = app.models.availability().mode;
const lanNote = host === '0.0.0.0' ? ' · 已启用局域网设备配对' : '';
console.log(`Dailybot · ${mode} · ${network} · http://127.0.0.1:${port}${lanNote}`);
let closing = false;
async function close(): Promise<void> {
  if (closing) return;
  closing = true;
  await Promise.all([server.close(), app.connectors.close()]);
  await app.close();
}
process.on('SIGINT', () => void close()); process.on('SIGTERM', () => void close());
