import { DEV_PORT, SERVICE_PORT } from '../service/paths.js';

const MIN_PORT = 1024;
const MAX_PORT = 65535;

export function resolveTestSimulation(argv: readonly string[]): boolean {
  return argv.includes('--dev') || argv.includes('--test-simulation');
}

export function resolvePort(argv: readonly string[], env: NodeJS.ProcessEnv): number {
  const fallback = argv.includes('--dev') ? DEV_PORT : SERVICE_PORT;
  const port = Number(env.DAILYBOT_PORT ?? fallback);
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) throw new Error('Invalid DAILYBOT_PORT');
  return port;
}
