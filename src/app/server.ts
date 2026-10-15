import { resolve } from 'node:path';
import { openApplication } from './bootstrap.js';
import { createHttpServer } from '../api/routes.js';
import { configureNetwork } from '../models/network.js';
const network = configureNetwork();
const dataDir = resolve(process.env.DAILYBOT_DATA_DIR ?? '.dailybot');
const port = Number(process.env.DAILYBOT_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid DAILYBOT_PORT');
const app = await openApplication({ dataDir });
const host = process.env.DAILYBOT_BIND_HOST ?? '127.0.0.1';
const allowedHosts = process.env.DAILYBOT_ALLOWED_HOSTS?.split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
const server = await createHttpServer(app, { dataDir, bindHost: host, allowedHosts }).catch(async error => { await app.close(); throw error; });
try { await server.listen({ host, port }); }
catch (error) { await app.close(); throw error; }
console.log(`Dailybot · ${app.models.selection().mode} · ${network} · http://127.0.0.1:${port}${host === '0.0.0.0' ? ' · 已启用局域网设备配对' : ''}`);
let closing = false;
async function close() { if (closing) return; closing = true; await server.close(); await app.close(); }
process.on('SIGINT', () => void close()); process.on('SIGTERM', () => void close());
