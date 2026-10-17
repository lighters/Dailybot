import { existsSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHealthReport, type HealthReport } from '../src/app/health.js';
import { runServiceCli } from '../src/service/cli.js';
import { systemRunner } from '../src/service/launchctl.js';
import type { ServiceDeps } from '../src/service/manager.js';
import { stableNodePath } from '../src/service/paths.js';

const LOOPBACK = '127.0.0.1';
const ALL_INTERFACES = '0.0.0.0';
const HEALTH_TIMEOUT_MS = 2_000;
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

// A wildcard listener and a loopback-only listener conflict differently, so probe both.
async function portInUse(port: number): Promise<boolean> {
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

async function fetchHealth(port: number): Promise<HealthReport | null> {
  try {
    const response = await fetch(`http://${LOOPBACK}:${port}/api/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    if (response.status !== 200) return null;
    return parseHealthReport(await response.json());
  } catch {
    return null;
  }
}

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
};

process.exitCode = await runServiceCli(process.argv.slice(2), deps, {
  out: (text) => console.log(text),
  isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
});
