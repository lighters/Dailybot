import { join } from 'node:path';

export const SERVICE_LABEL = 'com.dailybot.host';
export const SERVICE_PORT = 4317;
export const DEV_PORT = 4318;
/** Ports tried, from SERVICE_PORT up, when another host (another macOS user's) already holds it. */
export const SERVICE_PORT_RANGE = 20;
/** `pnpm dev:web`; it forwards /api to the development host. */
export const VITE_DEV_PORT = 5173;
/**
 * Every port a Dailybot host on this Mac may listen on, with the Vite dev server: their API trusts loopback, so a
 * command run with web off may not reach them (see RiskPaths.hostPorts).
 */
export const DAILYBOT_PORTS: readonly number[] = [
  ...Array.from({ length: SERVICE_PORT_RANGE }, (_, index) => SERVICE_PORT + index),
  VITE_DEV_PORT,
];
export const THROTTLE_INTERVAL_SEC = 10;
export const EXIT_TIMEOUT_SEC = 20;
export const MIN_NODE_VERSION = '24.19.0';

export interface ServicePaths {
  plist: string;
  dataDir: string;
  logDir: string;
  stdoutLog: string;
  stderrLog: string;
}

const HOMEBREW_NODE = /^(.*)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/;

// brew upgrade deletes the versioned Cellar directory, so prefer a path that survives upgrades.
export function stableNodePath(
  execPath: string,
  realpath: (path: string) => string,
  exists: (path: string) => boolean,
): string {
  const match = HOMEBREW_NODE.exec(execPath);
  if (match?.[1] === undefined || match[2] === undefined) return execPath;
  const [, prefix, formula] = match;
  const target = realpath(execPath);
  const candidates = [join(prefix, 'bin', 'node'), join(prefix, 'opt', formula, 'bin', 'node')];
  return candidates.find((path) => exists(path) && realpath(path) === target) ?? execPath;
}

export function servicePaths(home: string, label: string = SERVICE_LABEL): ServicePaths {
  const library = join(home, 'Library');
  const logDir = join(library, 'Logs', 'Dailybot');
  return {
    plist: join(library, 'LaunchAgents', `${label}.plist`),
    dataDir: join(library, 'Application Support', 'Dailybot'),
    logDir,
    stdoutLog: join(logDir, 'host.log'),
    stderrLog: join(logDir, 'host.err.log'),
  };
}
