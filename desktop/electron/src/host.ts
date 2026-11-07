// Health checks and the ServiceManager the Electron main process drives directly, ported from
// the removed Tauri shell's host.rs. The Tauri client ran the service CLI and parsed its JSON; here the manager is called.
import { appendFileSync, mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { ServiceError, ServiceManager, type ServiceDeps } from '../../../src/service/manager';
import { SERVICE_LABEL } from '../../../src/service/paths';
import { systemRunner } from '../../../src/service/launchctl';
import { fetchHealth, portInUse } from '../../../src/service/run';
import { NODE_RUNTIME_VERSION } from '../../../scripts/payload';

const NODE_BINARY = 'node/bin/node';
const DEV_DATA_DIR = '.dailybot';
const LOOPBACK = '127.0.0.1';
const HEALTH_PATH = '/api/health';
const HEALTH_REQUEST_TIMEOUT_MS = 2_000;
const HEALTH_POLL_INTERVAL_MS = 250;
// A host started before releases carried a version reports none; the host itself treats that as a dev build.
const UNVERSIONED_HOST = 'dev';
const UNREADABLE_MESSAGE = '后台服务程序返回了无法识别的结果';
const CLIENT_LOG = 'client.log';

export interface HealthSummary {
  ok: boolean;
  version: string;
  /** Unfinished tasks; a host from before this field existed reports none, which means unknown, not zero. */
  activeTasks: number | null;
  /** Which install answered; absent from hosts that predate it. */
  instance: string | null;
}

const ACCEPTANCE_HOME_FIELD = 'dailybotAcceptanceHome';
const ACCEPTANCE_FEED_FIELD = 'dailybotAcceptanceFeed';
const ACCEPTANCE_SERVICE_LABEL = 'com.dailybot.host.acceptance';
const LOCAL_FEED = /^http:\/\/127\.0\.0\.1:\d+\/$/;
const ACCEPTANCE_CONFIG_INVALID = 'the acceptance settings in the app package are invalid';

export interface ShellIdentity {
  home: string;
  serviceLabel: string;
  /** A local generic update feed; only an acceptance build has one, a release reads the private GitHub releases. */
  feedUrl: string | null;
}

function field(appPackage: object, name: string): unknown {
  return name in appPackage ? Reflect.get(appPackage, name) : undefined;
}

/**
 * The home every per-user path hangs off, the launchd label and the update feed. An acceptance build carries an
 * absolute `dailybotAcceptanceHome` (and optionally a local `dailybotAcceptanceFeed`) in its package.json, written
 * by electron-builder's extraMetadata and covered by the asar integrity check. It then keeps data, updates, logs,
 * profile and service definition there and uses its own label, because launchd labels are per user whatever HOME
 * is, and LaunchServices relaunches the app after an update with the real HOME.
 */
export function shellIdentity(appPackage: unknown, realHome: string): ShellIdentity {
  const pkg = typeof appPackage === 'object' && appPackage !== null ? appPackage : {};
  const home = field(pkg, ACCEPTANCE_HOME_FIELD);
  const feed = field(pkg, ACCEPTANCE_FEED_FIELD);
  if (home === undefined) {
    if (feed !== undefined) throw new Error(ACCEPTANCE_CONFIG_INVALID);
    return { home: realHome, serviceLabel: SERVICE_LABEL, feedUrl: null };
  }
  if (typeof home !== 'string' || !isAbsolute(home)) throw new Error(ACCEPTANCE_CONFIG_INVALID);
  if (feed !== undefined && (typeof feed !== 'string' || !LOCAL_FEED.test(feed))) throw new Error(ACCEPTANCE_CONFIG_INVALID);
  return { home, serviceLabel: ACCEPTANCE_SERVICE_LABEL, feedUrl: typeof feed === 'string' ? feed : null };
}

export function serviceManager(payloadRoot: string, home: string, label: string): ServiceManager {
  const deps: ServiceDeps = {
    home,
    uid: process.getuid?.() ?? 0,
    repoRoot: payloadRoot,
    nodePath: join(payloadRoot, NODE_BINARY),
    nodeVersion: `v${NODE_RUNTIME_VERSION}`,
    runner: systemRunner(),
    portInUse,
    fetchHealth,
    devDataDir: join(payloadRoot, DEV_DATA_DIR),
    freeGatewayUrl: process.env.DAILYBOT_FREE_GATEWAY_URL || undefined,
    enterpriseGatewayUrl: process.env.DAILYBOT_ENTERPRISE_GATEWAY_URL || undefined,
    label,
  };
  return new ServiceManager(deps);
}

/** The text a host failure shows: the manager's own readable message, never a stack, path or foreign error text. */
export function hostErrorText(error: unknown): string {
  return error instanceof ServiceError ? error.message : UNREADABLE_MESSAGE;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The port may be answered by another program, so the body is narrowed field by field.
function parseSummary(body: unknown): HealthSummary | null {
  if (!isRecord(body) || typeof body.ok !== 'boolean') return null;
  const version = isRecord(body.version) && typeof body.version.version === 'string' ? body.version.version : UNVERSIONED_HOST;
  return {
    ok: body.ok,
    version,
    activeTasks: typeof body.activeTasks === 'number' ? body.activeTasks : null,
    instance: typeof body.instance === 'string' ? body.instance : null,
  };
}

/** Asks the local host for /api/health; any connection, status or format problem counts as "no answer". */
export async function probeHealth(port: number, fetchImpl: typeof fetch = fetch): Promise<HealthSummary | null> {
  try {
    const response = await fetchImpl(`http://${LOOPBACK}:${port}${HEALTH_PATH}`, {
      signal: AbortSignal.timeout(HEALTH_REQUEST_TIMEOUT_MS),
    });
    if (response.status !== 200) return null;
    return parseSummary(await response.json());
  } catch {
    return null;
  }
}

/**
 * Ports are machine-wide, so the host on this install's port may be another macOS user's. A host is ours unless
 * both sides name an install and the names differ; a host or manager from before instances existed is trusted as before.
 */
export function sameInstall(found: string | null, expected: string | null): boolean {
  return found === null || expected === null || found === expected;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Polls until the host reports healthy; on timeout returns the last answer, if any, so callers can tell
 * "unhealthy" from "never answered". The deadline is wall-clock, so slow probes do not stretch the wait.
 */
export async function waitHealthy(
  probe: () => Promise<HealthSummary | null>,
  timeoutMs: number,
  sleep: (ms: number) => Promise<void> = realSleep,
  now: () => number = Date.now,
): Promise<HealthSummary | null> {
  const deadline = now() + timeoutMs;
  let last: HealthSummary | null = null;
  for (;;) {
    const summary = await probe();
    if (summary?.ok) return summary;
    if (summary) last = summary;
    const remaining = deadline - now();
    if (remaining <= 0) return last;
    await sleep(Math.min(HEALTH_POLL_INTERVAL_MS, remaining));
  }
}

/** The client's own lines, next to the host's logs in `logDir`; best effort, a log that cannot be written is skipped. */
export function appendClientLog(logDir: string, line: string, now: Date): void {
  try {
    mkdirSync(logDir, { recursive: true });
    appendFileSync(join(logDir, CLIENT_LOG), `${now.toISOString()} ${line}\n`);
  } catch {
    // Logging must never break the shell; the line still went to stderr.
  }
}
