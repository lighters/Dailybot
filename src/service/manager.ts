import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readBuildInfo, type BuildInfo } from '../app/build-info.js';
import type { HealthReport } from '../app/health.js';
import { tryAcquireHostLock } from '../app/host-lock.js';
import { launchctlArgs, parseLaunchctlPrint, type LaunchdState, type ServiceRunner } from './launchctl.js';
import { rotateLog, tailLines } from './logs.js';
import { MIN_NODE_VERSION, SERVICE_PORT, servicePaths } from './paths.js';
import { buildPlist, parsePlistConfig, type ServiceConfig } from './plist.js';

const SERVER_ENTRY = join('dist', 'server', 'app', 'server.js');
const WEB_ENTRY = join('dist', 'web', 'index.html');
const PRIVATE_DIR_MODE = 0o700;

const NEED_BUILD = '请先运行 pnpm build';
const NEED_NODE = '需要 Node 24.19 或更高版本';
const PORT_TAKEN = `端口 ${SERVICE_PORT} 已被其他程序占用`;
const DATA_LOCKED = 'Dailybot 数据目录已由另一个宿主占用';
const CHOOSE_IMPORT = '请使用 --import-dev-data 或 --no-import 明确选择';
const DEV_RUNNING = '请先停止正在使用 .dailybot 的 pnpm dev';
const NOT_INSTALLED = '服务未安装';
const NOT_INSTALLED_HINT = '服务未安装，请先运行 pnpm service install';
const STALE_PATHS = '服务定义中的路径已失效，请重新运行 pnpm service install';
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
}

export type ImportChoice = 'import' | 'skip' | 'ask';

export interface InstallOptions {
  lan: boolean;
  importChoice: ImportChoice;
}

export interface ServiceStatus {
  installed: boolean;
  running: boolean;
  pid: number | undefined;
  port: number;
  dataDir: string;
  lan: boolean;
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

function isEmptyDir(path: string): boolean {
  return !existsSync(path) || readdirSync(path).length === 0;
}

export class ServiceManager {
  private readonly paths;

  constructor(private readonly deps: ServiceDeps) {
    this.paths = servicePaths(deps.home);
  }

  async install(options: InstallOptions): Promise<{ changed: boolean; imported: boolean; status: ServiceStatus }> {
    const { repoRoot } = this.deps;
    if (!existsSync(join(repoRoot, SERVER_ENTRY)) || !existsSync(join(repoRoot, WEB_ENTRY))) {
      throw new ServiceError(NEED_BUILD);
    }
    if (nodeTooOld(this.deps.nodeVersion)) throw new ServiceError(NEED_NODE);
    const config = this.desiredConfig(options.lan);
    if (this.installedConfigMatches(config)) {
      return { changed: false, imported: false, status: await this.status() };
    }
    const state = await this.launchdState();
    const running = state.loaded && state.pid !== undefined;
    await this.assertPortAndLock(running);
    const imported = await this.importDevData(options.importChoice);
    this.writeDefinition(config);
    if (state.loaded) await this.run('bootout');
    await this.run('bootstrap');
    return { changed: true, imported, status: await this.status() };
  }

  async uninstall(): Promise<{ removed: boolean; dataDir: string; logDir: string }> {
    if ((await this.launchdState()).loaded) await this.run('bootout');
    const removed = existsSync(this.paths.plist);
    rmSync(this.paths.plist, { force: true });
    return { removed, dataDir: this.paths.dataDir, logDir: this.paths.logDir };
  }

  async start(): Promise<ServiceStatus> {
    if (!existsSync(this.paths.plist)) throw new ServiceError(NOT_INSTALLED_HINT);
    this.rotateLogs();
    if (!(await this.launchdState()).loaded) await this.run('bootstrap');
    return this.status();
  }

  async stop(): Promise<ServiceStatus> {
    if ((await this.launchdState()).loaded) await this.run('bootout');
    return this.status();
  }

  async restart(): Promise<ServiceStatus> {
    if (!(await this.launchdState()).loaded) throw new ServiceError(NOT_INSTALLED);
    this.rotateLogs();
    await this.run('kickstart');
    return this.status();
  }

  async status(): Promise<ServiceStatus> {
    const installed = existsSync(this.paths.plist);
    const config = installed ? parsePlistConfig(readFileSync(this.paths.plist, 'utf8')) : undefined;
    const state = await this.launchdState();
    const running = state.loaded && state.pid !== undefined;
    const port = config?.port ?? SERVICE_PORT;
    const health = running ? await this.deps.fetchHealth(port) : null;
    const builtVersion = readBuildInfo(join(this.deps.repoRoot, 'dist'));
    const version = health?.version ?? null;
    const restartNeeded =
      version !== null &&
      builtVersion !== null &&
      (version.commit !== builtVersion.commit || version.builtAt !== builtVersion.builtAt);
    return {
      installed,
      running,
      pid: state.pid,
      port,
      dataDir: config?.dataDir ?? this.paths.dataDir,
      lan: config?.lan ?? false,
      version,
      builtVersion,
      restartNeeded,
      health,
      logs: { stdout: this.paths.stdoutLog, stderr: this.paths.stderrLog },
      problems: config && this.hasStalePaths(config) ? [STALE_PATHS] : [],
    };
  }

  logs(lines: number): { stdout: string[]; stderr: string[] } {
    return { stdout: tailLines(this.paths.stdoutLog, lines), stderr: tailLines(this.paths.stderrLog, lines) };
  }

  private desiredConfig(lan: boolean): ServiceConfig {
    return {
      nodePath: this.deps.nodePath,
      repoRoot: this.deps.repoRoot,
      dataDir: this.paths.dataDir,
      port: SERVICE_PORT,
      lan,
      stdoutLog: this.paths.stdoutLog,
      stderrLog: this.paths.stderrLog,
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
    return parseLaunchctlPrint(await this.deps.runner.launchctl(launchctlArgs('print', this.deps.uid, this.paths.plist)));
  }

  private async run(action: 'bootstrap' | 'bootout' | 'kickstart'): Promise<void> {
    const result = await this.deps.runner.launchctl(launchctlArgs(action, this.deps.uid, this.paths.plist));
    if (result.code !== 0) throw new ServiceError(`${LAUNCHCTL_FAILED}（${action}）：${result.stderr.trim()}`);
  }

  private rotateLogs(): void {
    rotateLog(this.paths.stdoutLog);
    rotateLog(this.paths.stderrLog);
  }

  private async assertPortAndLock(running: boolean): Promise<void> {
    // A running service legitimately owns both the port and the data directory lock.
    if (running) return;
    if (await this.deps.portInUse(SERVICE_PORT)) throw new ServiceError(PORT_TAKEN);
    const lock = tryAcquireHostLock(this.paths.dataDir);
    if (!lock) throw new ServiceError(DATA_LOCKED);
    lock.release();
  }

  private async importDevData(choice: ImportChoice): Promise<boolean> {
    const source = this.deps.devDataDir;
    const target = this.paths.dataDir;
    if (choice === 'skip' || !isEmptyDir(target) || !existsSync(source)) return false;
    if (choice === 'ask') {
      if (!this.deps.confirmImport) throw new ServiceError(CHOOSE_IMPORT);
      if (!(await this.deps.confirmImport(source, target))) return false;
    }
    const lock = tryAcquireHostLock(source);
    if (!lock) throw new ServiceError(DEV_RUNNING);
    try {
      mkdirSync(dirname(target), { recursive: true });
      cpSync(source, target, { recursive: true });
      chmodSync(target, PRIVATE_DIR_MODE);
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
    writeFileSync(this.paths.plist, buildPlist(config));
    this.rotateLogs();
  }
}
