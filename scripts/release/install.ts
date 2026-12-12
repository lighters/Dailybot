import { createRequire } from 'node:module';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { BuildInfo } from '../../src/app/build-info.js';
import { RELEASE_NAME, RELEASE_OWNER } from '../../src/contracts/release.js';
import { UPDATES_DIR } from '../../desktop/electron/src/updates/state.js';
import { nextVersion } from './version.js';

/** Where the desktop client is installed; `pnpm release --local` replaces this bundle in place. */
export const INSTALLED_APP = '/Applications/Dailybot.app';
export const APP_ID = 'com.dailybot.desktop';
/** The swapped-in app brings its own host up on launch; this is how long it gets to answer with the new build. */
export const INSTALL_HEALTH_TIMEOUT_MS = 120_000;
export const INSTALL_POLL_MS = 2_000;
export const QUIT_TIMEOUT_MS = 30_000;

export const PROBLEM_NOT_INSTALLED = '后台服务未安装：先打开一次 Dailybot 客户端，让它托管宿主';
export const PROBLEM_REPO_HOSTED = '后台服务由仓库托管，换应用用不上它；运行 pnpm service restart 就能用上新构建';
export const busyHost = (active: number): string =>
  `宿主上还有 ${active} 项任务在排队或运行，换应用会打断它们；等它们完成后再试`;

/** The parts of `pnpm service status --json` a local install decides on. */
export interface InstallTarget {
  installed: boolean;
  source: 'app' | 'repo';
  activeTasks: number | null;
  healthy: boolean;
  version: BuildInfo | null;
}

/** The updater keeps its rollback copy under this root; the local install backs up to the same place. */
export function updatesRoot(home: string): string {
  return join(home, UPDATES_DIR);
}

// Use exactly the YAML parser and version ordering used by the pinned updater, without starting Electron.
function updaterRequire() {
  return createRequire(createRequire(import.meta.url).resolve('electron-updater'));
}

export function assertUpdateChannel(yaml: string): void {
  const parser: { load(text: string): unknown } = updaterRequire()('js-yaml');
  const feed = {
    provider: 'github', owner: RELEASE_OWNER, repo: RELEASE_NAME, private: false,
    updaterCacheDirName: 'dailybot-desktop-updater',
  };
  try {
    if (isDeepStrictEqual(parser.load(yaml), feed)) return;
  } catch {
    // Never echo a parser diagnostic containing the packaged configuration.
  }
  throw new Error('应用内的 app-update.yml 缺失或与正式更新源不符，已停止安装');
}

export function assertLocalUpgrade(candidate: string, installed: string[]): void {
  const semver: { valid(version: string): string | null; gt(a: string, b: string): boolean } = updaterRequire()('semver');
  if (semver.valid(candidate) !== candidate || installed.some(value => semver.valid(value) !== value || !semver.gt(candidate, value))) {
    throw new Error('本机版本无法识别或待安装版本未递增，已停止安装');
  }
}

/** Local installs leave no tag. Include both on-disk versions in the Shanghai day's sequence. */
export function nextLocalVersion(now: Date, tags: string[], installed: string[]): string {
  const version = nextVersion(now, [...tags, ...installed.map(value => `v${value}`)]);
  assertLocalUpgrade(version, installed);
  return version;
}

export function localInstallProblems(target: InstallTarget): string[] {
  if (!target.installed) return [PROBLEM_NOT_INSTALLED];
  if (target.source === 'repo') return [PROBLEM_REPO_HOSTED];
  if (target.activeTasks === null) return ['暂时无法核实宿主上的任务数，等服务恢复后再试'];
  return target.activeTasks > 0 ? [busyHost(target.activeTasks)] : [];
}

/** The host answers with the build it runs: version and commit must be this release's, and never a dirty build. */
export function installedBuildMatches(info: BuildInfo | null, version: string, commit: string): boolean {
  return info !== null && info.version === version && info.commit === commit && !info.dirty;
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function buildInfo(value: unknown): BuildInfo | null {
  const info = record(value);
  if (info === null) return null;
  const { version, commit, builtAt, dirty } = info;
  if (typeof version !== 'string' || typeof commit !== 'string' || typeof builtAt !== 'string' || typeof dirty !== 'boolean') {
    return null;
  }
  return { version, commit, builtAt, dirty };
}

/** Reads the service CLI's `--json` output; a failed command or an unexpected shape is an error, not a guess. */
export function parseServiceStatus(json: string): InstallTarget {
  const output = record(JSON.parse(json));
  if (output === null) throw new Error('服务状态输出不是对象');
  if (output.ok !== true) throw new Error(typeof output.error === 'string' ? output.error : '服务状态命令失败');
  const status = record(output.status);
  if (status === null) throw new Error('服务状态输出缺少 status');
  const health = record(status.health);
  const activeTasks = health?.activeTasks;
  if (typeof status.installed !== 'boolean' || (status.source !== 'app' && status.source !== 'repo')) {
    throw new Error('服务状态输出缺少 installed 或 source');
  }
  return {
    installed: status.installed,
    source: status.source,
    activeTasks: typeof activeTasks === 'number' && Number.isSafeInteger(activeTasks) && activeTasks >= 0
      ? activeTasks : status.running === false && status.health === null ? 0 : null,
    healthy: health?.ok === true,
    version: buildInfo(status.version),
  };
}
