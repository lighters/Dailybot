import { join } from 'node:path';

export const SERVICE_LABEL = 'com.dailybot.host';
export const SERVICE_PORT = 4317;
export const DEV_PORT = 4318;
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

export function servicePaths(home: string): ServicePaths {
  const library = join(home, 'Library');
  const logDir = join(library, 'Logs', 'Dailybot');
  return {
    plist: join(library, 'LaunchAgents', `${SERVICE_LABEL}.plist`),
    dataDir: join(library, 'Application Support', 'Dailybot'),
    logDir,
    stdoutLog: join(logDir, 'host.log'),
    stderrLog: join(logDir, 'host.err.log'),
  };
}
