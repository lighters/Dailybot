import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { readBuildInfo, type BuildInfo } from '../app/build-info.js';
import { instanceId, type HealthReport } from '../app/health.js';
import { tryAcquireHostLock } from '../app/host-lock.js';
import { launchctlArgs, parseLaunchctlPrint, type LaunchdState, type ServiceRunner } from './launchctl.js';
import { rotateLog, tailLines } from './logs.js';
import { DEV_PORT, MIN_NODE_VERSION, SERVICE_LABEL, SERVICE_PORT, SERVICE_PORT_RANGE, servicePaths } from './paths.js';
import { buildPlist, parsePlistConfig, type ServiceConfig } from './plist.js';

const SERVER_ENTRY = join('dist', 'server', 'app', 'server.js');
const WEB_ENTRY = join('dist', 'web', 'index.html');
const APP_PAYLOAD_MARKER = '.app/Contents/Resources/';
const PRIVATE_DIR_MODE = 0o700;
const BOOTOUT_POLL_MS = 100;
const BOOTOUT_WAIT_MS = 5_000;
// Lock files describe a live process, never data; a copied one could outlive its owner.
const LOCK_FILES = ['host-lock.sqlite', 'host-lock.sqlite-journal'];

const NEED_BUILD = '请先运行 pnpm build';
const NEED_NODE = '需要 Node 24.19 或更高版本';
const LAST_PORT = SERVICE_PORT + SERVICE_PORT_RANGE - 1;
const PORT_TAKEN = `端口 ${SERVICE_PORT}–${LAST_PORT} 都已被其他程序占用`;
const DATA_LOCKED = 'Dailybot 数据目录已由另一个宿主占用';
const FOREIGN_HOST = '这个端口上运行的是另一个 Dailybot（不是这个安装的数据目录），可能属于这台 Mac 上的其他用户';
const CHOOSE_IMPORT = '请使用 --import-dev-data 或 --no-import 明确选择';
const DEV_RUNNING = '请先停止正在使用 .dailybot 的 pnpm dev';
const NOT_INSTALLED = '服务未安装';
const NOT_INSTALLED_HINT = '服务未安装，请先运行 pnpm service install';
// Queued work resumes after a restart, but a reply cut off mid-stream loses its partial text and may be requested again,
// which spends budget a second time.
const busyHost = (active: number) =>
  `宿主上还有 ${active} 项任务在排队或运行，重启会打断它们。等它们完成后再试；任务一直不结束时加 --force。`;
const STALE_PATHS = '服务定义中的路径已失效，请重新运行 pnpm service install';
const NOT_STOPPED = '服务未能停止，请稍后重试';
const LAUNCHCTL_FAILED = 'launchctl 执行失败';

export interface ServiceDeps {
  home: string;
  uid: number;
  repoRoot: string;
  nodePath: string;
  nodeVersion: string;
  runner: ServiceRunner;
  portInUse(port: number): Promise<boolean>;
  fetchHealth(port: number): Promise<HealthReport | null>;
  confirmImport?(source: string, target: string): Promise<boolean>;
  devDataDir: string;
  /** DAILYBOT_FREE_GATEWAY_URL of the installing shell, carried into the launchd environment. */
  freeGatewayUrl?: string;
  /** Undefined inherits the installed address; null explicitly removes it. */
  enterpriseGatewayUrl?: string | null;
  /** launchd labels are per user whatever HOME is, so an acceptance build needs its own to leave the real host alone. */
  label?: string;
  sleep?(ms: number): Promise<void>;
}

export type ImportChoice = 'import' | 'skip' | 'ask';

export interface InstallOptions {
  lan: boolean;
  importChoice: ImportChoice;
  /** Another data directory for the service, e.g. a clean personal environment; the default stays the shared one. */
  dataDir?: string;
}

export type ServiceSource = 'app' | 'repo';

export interface ServiceStatus {
  installed: boolean;
  running: boolean;
  pid: number | null;
  lastExitCode: number | null;
  port: number;
  dataDir: string;
  /** The instance id this install's host reports in /api/health; the desktop client checks it. */
  instance: string;
  lan: boolean;
  source: ServiceSource;
  /** The payload root the installed definition runs from, so a client can tell whether the service is its own. */
  payloadRoot: string | null;
  version: BuildInfo | null;
  builtVersion: BuildInfo | null;
  restartNeeded: boolean;
  health: HealthReport | null;
  logs: { stdout: string; stderr: string };
  problems: string[];
}

export class ServiceError extends Error {}

function versionParts(version: string): number[] {
  return version
    .replace(/^v/, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
}

function nodeTooOld(version: string): boolean {
  const have = versionParts(version);
  const need = versionParts(MIN_NODE_VERSION);
  for (let index = 0; index < need.length; index += 1) {
    const diff = (have[index] ?? 0) - (need[index] ?? 0);
    if (diff !== 0) return diff < 0;
  }
  return false;
}

function sameConfig(a: ServiceConfig, b: ServiceConfig): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function installedConfig(plist: string): ServiceConfig | undefined {
  return existsSync(plist) ? parsePlistConfig(readFileSync(plist, 'utf8')) : undefined;
}

function isEmptyDir(path: string): boolean {
  return !existsSync(path) || readdirSync(path).every((name) => LOCK_FILES.includes(name));
}

export class ServiceManager {
  private readonly paths;

  private readonly label: string;

  constructor(private readonly deps: ServiceDeps) {
    this.label = deps.label ?? SERVICE_LABEL;
    this.paths = servicePaths(deps.home, this.label);
  }

  async install(
    options: InstallOptions,
  ): Promise<{ changed: boolean; imported: boolean; status: ServiceStatus; previousPort?: number }> {
    const { repoRoot } = this.deps;
    if (!existsSync(join(repoRoot, SERVER_ENTRY)) || !existsSync(join(repoRoot, WEB_ENTRY))) {
      throw new ServiceError(NEED_BUILD);
    }
    if (nodeTooOld(this.deps.nodeVersion)) throw new ServiceError(NEED_NODE);
    const state = await this.launchdState();
    const running = state.loaded && state.pid !== undefined;
    const installed = installedConfig(this.paths.plist);
    // A running service already owns its port; otherwise the port is chosen before anything is written.
    const port = running ? (installed?.port ?? SERVICE_PORT) : await this.freePort(installed?.port);
    const config = this.desiredConfig(options.lan, options.dataDir ?? this.paths.dataDir, port, installed);
    // A matching definition that is not loaded (failed bootstrap) still has to be loaded.
    if (state.loaded && this.installedConfigMatches(config)) {
      return { changed: false, imported: false, status: await this.status() };
    }
    // A running service owns the port, but only its own data directory: a different target still needs the probe.
    await this.assertLock(config.dataDir, running && installed?.dataDir === config.dataDir);
    // Emptiness ignores lock files, so the probe above (which creates one) does not hide an empty directory.
    const imported = await this.importDevData(options.importChoice, config.dataDir);
    this.writeDefinition(config);
    if (state.loaded) await this.bootoutAndWait();
    await this.run('bootstrap');
    const moved = installed !== undefined && installed.port !== port;
    return { changed: true, imported, status: await this.status(), ...(moved ? { previousPort: installed.port } : {}) };
  }

  async uninstall(): Promise<{ removed: boolean; dataDir: string; logDir: string }> {
    // Read before removing the plist: it is the only record of a custom data directory.
    const dataDir = installedConfig(this.paths.plist)?.dataDir ?? this.paths.dataDir;
    if ((await this.launchdState()).loaded) await this.bootoutAndWait();
    const removed = existsSync(this.paths.plist);
    rmSync(this.paths.plist, { force: true });
    return { removed, dataDir, logDir: this.paths.logDir };
  }

  async start(): Promise<ServiceStatus> {
    if (!existsSync(this.paths.plist)) throw new ServiceError(NOT_INSTALLED_HINT);
    this.rotateLogs();
    const state = await this.launchdState();
    const installed = installedConfig(this.paths.plist);
    // Stopped while something else (another user's host) took its port: move to a free one rather than crash-loop.
    if (state.pid === undefined && installed && (await this.deps.portInUse(installed.port))) {
      this.writeDefinition({ ...installed, port: await this.freePort(installed.port) });
      if (state.loaded) await this.bootoutAndWait();
      await this.run('bootstrap');
      return this.status();
    }
    if (!state.loaded) await this.run('bootstrap');
    return this.status();
  }

  // Not guarded: the desktop updater stops the host before replacing it and again to roll back.
  async stop(): Promise<ServiceStatus> {
    if ((await this.launchdState()).loaded) await this.bootoutAndWait();
    return this.status();
  }

  async restart(options: { force?: boolean } = {}): Promise<ServiceStatus> {
    if (!(await this.launchdState()).loaded) throw new ServiceError(NOT_INSTALLED);
    if (!options.force) await this.requireIdle();
    this.rotateLogs();
    await this.run('kickstart');
    return this.status();
  }

  /**
   * A host that does not answer (stopped, hung, or too old to report its work) is treated as idle: the guard is a
   * courtesy for a manual restart, not a lock.
   */
  private async requireIdle() {
    const active = (await this.status()).health?.activeTasks ?? 0;
    if (active > 0) throw new ServiceError(busyHost(active));
  }

  async status(): Promise<ServiceStatus> {
    const installed = existsSync(this.paths.plist);
    const config = installed ? parsePlistConfig(readFileSync(this.paths.plist, 'utf8')) : undefined;
    const state = await this.launchdState();
    const running = state.loaded && state.pid !== undefined;
    const port = config?.port ?? SERVICE_PORT;
    const dataDir = config?.dataDir ?? this.paths.dataDir;
    const instance = instanceId(dataDir);
    const answered = running ? await this.deps.fetchHealth(port) : null;
    // Another install's host is never reported as ours; a host from before instances existed is trusted as before.
    const foreign = answered?.instance !== undefined && answered.instance !== instance;
    const health = foreign ? null : answered;
    const builtVersion = readBuildInfo(join(this.deps.repoRoot, 'dist'));
    const version = health?.version ?? null;
    const restartNeeded =
      version !== null &&
      builtVersion !== null &&
      (version.version !== builtVersion.version ||
        version.commit !== builtVersion.commit ||
        version.builtAt !== builtVersion.builtAt);
    return {
      installed,
      running,
      pid: state.pid ?? null,
      lastExitCode: state.loaded && !running ? (state.lastExitCode ?? null) : null,
      port,
      dataDir,
      instance,
      lan: config?.lan ?? false,
      source: (config?.repoRoot ?? this.deps.repoRoot).includes(APP_PAYLOAD_MARKER) ? 'app' : 'repo',
      payloadRoot: config?.repoRoot ?? null,
      version,
      builtVersion,
      restartNeeded,
      health,
      logs: { stdout: this.paths.stdoutLog, stderr: this.paths.stderrLog },
      problems: [...(config && this.hasStalePaths(config) ? [STALE_PATHS] : []), ...(foreign ? [FOREIGN_HOST] : [])],
    };
  }

  logs(lines: number): { stdout: string[]; stderr: string[] } {
    return { stdout: tailLines(this.paths.stdoutLog, lines), stderr: tailLines(this.paths.stderrLog, lines) };
  }

  private desiredConfig(lan: boolean, dataDir: string, port: number, installed?: ServiceConfig): ServiceConfig {
    const enterpriseGatewayUrl = this.deps.enterpriseGatewayUrl === undefined
      ? installed?.enterpriseGatewayUrl : this.deps.enterpriseGatewayUrl;
    return {
      nodePath: this.deps.nodePath,
      repoRoot: this.deps.repoRoot,
      dataDir,
      port,
      lan,
      stdoutLog: this.paths.stdoutLog,
      stderrLog: this.paths.stderrLog,
      ...(this.deps.freeGatewayUrl ? { freeGatewayUrl: this.deps.freeGatewayUrl } : {}),
      ...(enterpriseGatewayUrl !== undefined && enterpriseGatewayUrl !== null ? { enterpriseGatewayUrl } : {}),
    };
  }

  private installedConfigMatches(config: ServiceConfig): boolean {
    if (!existsSync(this.paths.plist)) return false;
    const current = parsePlistConfig(readFileSync(this.paths.plist, 'utf8'));
    return current !== undefined && sameConfig(current, config);
  }

  private hasStalePaths(config: ServiceConfig): boolean {
    return !existsSync(config.nodePath) || !existsSync(join(config.repoRoot, SERVER_ENTRY));
  }

  private async launchdState(): Promise<LaunchdState> {
    return parseLaunchctlPrint(
      await this.deps.runner.launchctl(launchctlArgs('print', this.deps.uid, this.paths.plist, this.label)),
    );
  }

  private async run(action: 'bootstrap' | 'bootout' | 'kickstart'): Promise<void> {
    const result = await this.deps.runner.launchctl(launchctlArgs(action, this.deps.uid, this.paths.plist, this.label));
    if (result.code !== 0) throw new ServiceError(`${LAUNCHCTL_FAILED}（${action}）：${result.stderr.trim()}`);
  }

  private async bootoutAndWait(): Promise<void> {
    await this.run('bootout');
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (let waited = 0; waited < BOOTOUT_WAIT_MS; waited += BOOTOUT_POLL_MS) {
      if (!(await this.launchdState()).loaded) return;
      await sleep(BOOTOUT_POLL_MS);
    }
    throw new ServiceError(NOT_STOPPED);
  }

  private rotateLogs(): void {
    rotateLog(this.paths.stdoutLog);
    rotateLog(this.paths.stderrLog);
  }

  /**
   * The port this install keeps: the one it was given before if still free and in range, else the first free one
   * from SERVICE_PORT up. Ports are machine-wide, so a second macOS user's install must not fail on the first
   * user's host; the desktop client reads the port from the service status. DEV_PORT stays free for `pnpm dev`.
   */
  private async freePort(previous: number | undefined): Promise<number> {
    const range = Array.from({ length: SERVICE_PORT_RANGE }, (_, i) => SERVICE_PORT + i).filter(p => p !== DEV_PORT);
    const keep = previous !== undefined && range.includes(previous);
    const candidates = keep ? [previous, ...range.filter(p => p !== previous)] : range;
    for (const port of candidates) {
      if (!(await this.deps.portInUse(port))) return port;
    }
    throw new ServiceError(PORT_TAKEN);
  }

  private async assertLock(dataDir: string, ownsDataDir: boolean): Promise<void> {
    if (ownsDataDir) return;
    const lock = tryAcquireHostLock(dataDir);
    if (!lock) throw new ServiceError(DATA_LOCKED);
    lock.release();
  }

  private async importDevData(choice: ImportChoice, target: string): Promise<boolean> {
    const source = this.deps.devDataDir;
    if (choice === 'skip' || !isEmptyDir(target) || !existsSync(source)) return false;
    if (choice === 'ask') {
      if (!this.deps.confirmImport) throw new ServiceError(CHOOSE_IMPORT);
      if (!(await this.deps.confirmImport(source, target))) return false;
    }
    const lock = tryAcquireHostLock(source);
    if (!lock) throw new ServiceError(DEV_RUNNING);
    // Copy aside and rename so an interrupted copy is never mistaken for complete data.
    const staging = join(dirname(target), `${basename(target)}.importing-${randomBytes(4).toString('hex')}`);
    try {
      mkdirSync(dirname(target), { recursive: true });
      cpSync(source, staging, { recursive: true, filter: (path) => !LOCK_FILES.includes(basename(path)) });
      chmodSync(staging, PRIVATE_DIR_MODE);
      rmSync(target, { recursive: true, force: true });
      renameSync(staging, target);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    } finally {
      lock.release();
    }
    return true;
  }

  private writeDefinition(config: ServiceConfig): void {
    mkdirSync(config.dataDir, { recursive: true, mode: PRIVATE_DIR_MODE });
    chmodSync(config.dataDir, PRIVATE_DIR_MODE);
    mkdirSync(this.paths.logDir, { recursive: true });
    mkdirSync(dirname(this.paths.plist), { recursive: true });
    writeFileSync(this.paths.plist, buildPlist(config, this.label));
    this.rotateLogs();
  }
}
