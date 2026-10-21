// The startup decision and flow, ported from the removed Tauri shell's startup.rs and decide_startup in host.rs.
// Everything the flow touches (service manager, dialogs, windows, tray) arrives through StartupPorts.
import { join } from 'node:path';
import type { ServiceManager, ServiceStatus } from '../../../src/service/manager';
import { hostErrorText, sameInstall, waitHealthy, type HealthSummary } from './host';

export const HOST_START_TIMEOUT_MS = 30_000;
const DMG_MOUNT_PREFIX = '/Volumes/';
const TRANSLOCATION_MARKER = 'AppTranslocation';
const HOST_ORIGIN = 'http://127.0.0.1';

const CHECKING = '正在检查后台服务…';
const INSTALLING = '正在安装并启动后台服务…';
const STARTING = '正在启动后台服务…';
const WAITING = '正在等待宿主就绪…';
const NEEDS_MOVE = '请先把 Dailybot 拖到“应用程序”再打开';
const NOT_READY = '宿主在 30 秒内没有就绪';
const FOREIGN_HOST =
  '这个端口上运行的是另一个 Dailybot（可能属于这台 Mac 上的其他用户），没有打开它。请重新运行安装，让 Dailybot 换一个端口。';
const UNHEALTHY = '宿主已启动，但健康检查未通过';
const PAGE_NOT_OPENED = '无法打开 Dailybot 页面';

export type StartupDecision =
  | { kind: 'ready' }
  | { kind: 'start' }
  | { kind: 'install'; dataDir: string | null; lan: boolean }
  | { kind: 'confirmTakeover'; dataDir: string; lan: boolean }
  | { kind: 'needsMove' };

/** Running from the disk image or a translocated copy would point launchd at a path that disappears. */
export function needsMove(payloadRoot: string): boolean {
  return payloadRoot.startsWith(DMG_MOUNT_PREFIX) || payloadRoot.includes(TRANSLOCATION_MARKER);
}

export function decideStartup(status: ServiceStatus | null, payloadRoot: string): StartupDecision {
  if (needsMove(payloadRoot)) return { kind: 'needsMove' };
  if (!status?.installed) return { kind: 'install', dataDir: null, lan: false };
  if (status.source === 'repo') return { kind: 'confirmTakeover', dataDir: status.dataDir, lan: status.lan };
  if (status.payloadRoot === payloadRoot) return { kind: status.running ? 'ready' : 'start' };
  return { kind: 'install', dataDir: status.dataDir, lan: status.lan };
}

export type HostState =
  | { phase: 'starting' | 'blocked' | 'updating'; message: string }
  | { phase: 'failed'; error: string; logDir: string }
  | { phase: 'ready' };

export interface StartupPorts {
  manager: Pick<ServiceManager, 'status' | 'install' | 'start'>;
  /** Settles an update left half done; false means the app is restarting into the old version, so startup stops. */
  recover(notice: (message: string) => void): Promise<boolean>;
  confirmTakeover(): Promise<boolean>;
  /** Asks /api/health on the port; another install's host counts as no answer when `instance` names this one. */
  probe(port: number, instance: string | null): Promise<HealthSummary | null>;
  /** Loads the host page; rejects when it did not load, and the startup page then stays to offer 重试. */
  openHost(port: number): Promise<void>;
  onReady(port: number, instance: string | null): void;
  setState(state: HostState): void;
  setHostLabel(label: 'starting' | 'running' | 'stopped' | 'failed'): void;
  quit(): void;
  logDir: string;
  /** Replaces the real wait between health polls. */
  sleep?(ms: number): Promise<void>;
  /** Replaces the clock the health deadline reads. */
  now?(): number;
}

const CLIENT_PROFILE_DIR = 'Library/Application Support/Dailybot Client';

/**
 * Where Chromium keeps the shell's profile (cookies, storage, caches). Electron's default, Application Support/
 * Dailybot, is the host's default data directory: the profile would be snapshotted and restored with the data.
 */
export function clientProfileDir(home: string): string {
  return join(home, CLIENT_PROFILE_DIR);
}

// The query tells the page it sits under the hidden title bar, so it keeps the top band free for the window controls.
export function hostUrl(port: number, pendingChat: string | null): string {
  const fragment = pendingChat === null ? '' : `#open/${encodeURIComponent(pendingChat)}`;
  return `${HOST_ORIGIN}:${port}/?shell=desktop${fragment}`;
}

class StartupFailure extends Error {}

async function connect(ports: StartupPorts, port: number, instance: string): Promise<void> {
  ports.setState({ phase: 'starting', message: WAITING });
  // Another install's host on this port is never opened: it counts as no answer.
  const answer = await waitHealthy(() => ports.probe(port, instance), HOST_START_TIMEOUT_MS, ports.sleep, ports.now);
  if (answer?.ok) {
    // The load error may carry the URL; the page only gets the fixed text.
    await ports.openHost(port).catch(() => {
      throw new StartupFailure(PAGE_NOT_OPENED);
    });
    ports.setState({ phase: 'ready' });
    ports.onReady(port, instance);
    return;
  }
  if (answer) throw new StartupFailure(UNHEALTHY);
  // Asked without an expected install, every answer shows up, so a foreign host is told apart from none at all.
  const anyAnswer = await ports.probe(port, null);
  throw new StartupFailure(anyAnswer && !sameInstall(anyAnswer.instance, instance) ? FOREIGN_HOST : NOT_READY);
}

async function install(ports: StartupPorts, dataDir: string | null, lan: boolean): Promise<ServiceStatus> {
  ports.setState({ phase: 'starting', message: INSTALLING });
  // Never imports dev data: the client keeps whatever data directory the service already used.
  const result = await ports.manager.install({ lan, importChoice: 'skip', ...(dataDir === null ? {} : { dataDir }) });
  return result.status;
}

async function run(payloadRoot: string, ports: StartupPorts): Promise<void> {
  ports.setState({ phase: 'starting', message: CHECKING });
  // An update left half done decides first whether the host may start at all.
  const proceed = await ports.recover((message) => ports.setState({ phase: 'updating', message }));
  if (!proceed) return;
  ports.setState({ phase: 'starting', message: CHECKING });
  const status = await ports.manager.status();
  const decision = decideStartup(status, payloadRoot);
  let serving = status;
  switch (decision.kind) {
    case 'needsMove':
      ports.setState({ phase: 'blocked', message: NEEDS_MOVE });
      ports.setHostLabel(status.running ? 'running' : 'stopped');
      return;
    case 'confirmTakeover':
      if (!(await ports.confirmTakeover())) {
        ports.quit();
        return;
      }
      serving = await install(ports, decision.dataDir, decision.lan);
      break;
    case 'install':
      serving = await install(ports, decision.dataDir, decision.lan);
      break;
    case 'start':
      ports.setState({ phase: 'starting', message: STARTING });
      serving = await ports.manager.start();
      break;
    case 'ready':
      break;
  }
  await connect(ports, serving.port, serving.instance);
}

/** Runs the whole flow once; every failure ends as a `failed` state with readable text, never a thrown error. */
export async function runStartup(payloadRoot: string, ports: StartupPorts): Promise<void> {
  try {
    await run(payloadRoot, ports);
  } catch (error) {
    const text = error instanceof StartupFailure ? error.message : hostErrorText(error);
    ports.setState({ phase: 'failed', error: text, logDir: ports.logDir });
    ports.setHostLabel('failed');
  }
}
