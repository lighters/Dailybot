import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { GATEWAY_DB_FILE } from './admin.js';
import { createGatewayServer } from './server.js';
import { GatewayStore } from './store.js';

export const UPSTREAM_URL = 'https://api.minimaxi.com/anthropic';
const DEFAULT_PORT = 8787;
const DEFAULT_HOST = '127.0.0.1';
const MAX_PORT = 65535;
const FAILURE = 1;
const MISSING_KEY = '缺少环境变量 MINIMAX_API_KEY，免费模型网关未启动';
const MISSING_DATA_DIR = '缺少环境变量 GATEWAY_DATA_DIR，免费模型网关未启动';
const INVALID_PORT = 'GATEWAY_PORT 必须是 1 到 65535 之间的整数，免费模型网关未启动';

function exitWith(message: string): never {
  console.error(message);
  process.exit(FAILURE);
}

function readPort(raw: string | undefined): number {
  if (!raw) return DEFAULT_PORT;
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return port >= 1 && port <= MAX_PORT ? port : exitWith(INVALID_PORT);
}

async function main(): Promise<void> {
  const upstreamKey = process.env.MINIMAX_API_KEY;
  if (!upstreamKey) exitWith(MISSING_KEY);
  const dataDir = process.env.GATEWAY_DATA_DIR;
  if (!dataDir) exitWith(MISSING_DATA_DIR);
  const port = readPort(process.env.GATEWAY_PORT);
  const host = process.env.GATEWAY_HOST || DEFAULT_HOST;

  mkdirSync(dataDir, { recursive: true });
  const store = new GatewayStore(join(dataDir, GATEWAY_DB_FILE));
  store.recoverInterrupted();
  const server = createGatewayServer({ store, upstreamUrl: UPSTREAM_URL, upstreamKey, logger: { level: 'info' } });

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      await server.close();
    } finally {
      store.close();
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  try {
    await server.listen({ port, host });
  } catch {
    store.close();
    exitWith(`免费模型网关无法监听 ${host}:${port}，请检查端口是否被占用`);
  }
}

void main();
