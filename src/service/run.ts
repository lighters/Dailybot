import { existsSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseHealthReport, type HealthReport } from '../app/health.js';
import { runServiceCli } from './cli.js';
import { systemRunner } from './launchctl.js';
import type { ServiceDeps } from './manager.js';
import { stableNodePath } from './paths.js';

const LOOPBACK = '127.0.0.1';
const ALL_INTERFACES = '0.0.0.0';
const HEALTH_TIMEOUT_MS = 2_000;

// A wildcard listener and a loopback-only listener conflict differently, so probe both.
export async function portInUse(port: number): Promise<boolean> {
  return (await hostInUse(port, LOOPBACK)) || (await hostInUse(port, ALL_INTERFACES));
}

function hostInUse(port: number, host: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        resolve(true);
      } else {
        reject(error);
      }
    });
    probe.listen(port, host, () => {
      probe.close(() => resolve(false));
    });
  });
}

export async function fetchHealth(port: number): Promise<HealthReport | null> {
  try {
    const response = await fetch(`http://${LOOPBACK}:${port}/api/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    if (response.status !== 200) return null;
    return parseHealthReport(await response.json());
  } catch {
    return null;
  }
}

export function runService(argv: string[], repoRoot: string): Promise<number> {
  const deps: ServiceDeps = {
    home: homedir(),
    uid: process.getuid?.() ?? 0,
    repoRoot,
    nodePath: stableNodePath(process.execPath, realpathSync, existsSync),
    nodeVersion: process.version,
    runner: systemRunner(),
    portInUse,
    fetchHealth,
    devDataDir: join(repoRoot, '.dailybot'),
    freeGatewayUrl: process.env.DAILYBOT_FREE_GATEWAY_URL || undefined,
    enterpriseGatewayUrl: process.env.DAILYBOT_ENTERPRISE_GATEWAY_URL || undefined,
  };
  return runServiceCli(argv, deps, {
    out: (text) => process.stdout.write(`${text}\n`),
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  });
}
