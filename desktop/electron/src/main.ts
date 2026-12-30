// The Electron main process: single instance, startup order and the wiring between the pure modules and Electron.
// Ported from main.rs and the glue in startup.rs, updater.rs and notifications.rs.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Menu, Notification, app, autoUpdater as nativeUpdater, dialog, ipcMain, session, shell } from 'electron';
import { ServiceError, type ServiceManager } from '../../../src/service/manager';
import { NOTIFICATION_SETTINGS_URL, type ClientAction } from './client-links';
import {
  appendClientLog,
  hostErrorText,
  probeHealth,
  sameInstall,
  serviceManager,
  shellIdentity,
  waitHealthy,
  type HealthSummary,
  type ShellIdentity,
} from './host';
import { answerPromptArgs, commandAllowed, commandErrorText } from './ipc';
import { startNotifications, type Delivery, type NotificationDeps, type Notifier } from './notifications';
import { clientProfileDir, decideStartup, runStartup, type HostState, type StartupPorts } from './startup';
import { DOWNLOAD_URL } from '../../../src/contracts/release';
import { appMenuTemplate, updateMenuStatus, type MenuActions } from './app-menu';
import type { ApplyHost } from './updates/apply';
import { UpdateController, type UpdateUi } from './updates/controller';
import { electronUpdater } from './updates/electron-updater';
import { updatesEnabled } from './updates/enabled';
import { ApplyProgress } from './updates/progress';
import {
  noticeMessage,
  recoverAtStart,
  type RecoverHost,
  type RecoveryNotice,
  type Relauncher,
  type UpdateRoots,
} from './updates/recover';
import { UPDATES_DIR, timestamp } from './updates/state';
import { ShellWindows, shellUiDir } from './windows';
import { READER_SWITCH } from '../../../src/contracts/feishu-guest';
import { runPublicReader } from './public-reader';

const LOG_DIR = 'Library/Logs/Dailybot';
const PAYLOAD_RESOURCE = 'host';
const PAYLOAD_ENV = 'DAILYBOT_DESKTOP_PAYLOAD';
const APP_EXTENSION = '.app';
const OPEN_COMMAND = '/usr/bin/open';
const OPEN_NEW_INSTANCE = '-n';
const CHANNEL = 'shell';
const NOTIFY_TITLE = 'Dailybot';
const NOTIFICATION_WAIT_MS = 10_000;

const PAYLOAD_MISSING = '找不到应用内的宿主文件，请重新安装 Dailybot';
const STOP_INCOMPLETE = '后台服务没有停止';
const NOT_OURS = '后台服务没有由本应用托管';
const NOT_IN_BUNDLE = '只有从“应用程序”打开的 Dailybot 才能更新';
const CHECKING_UPDATES = '正在检查更新…';
const CHECK_UPDATES_TITLE = '检查更新';
const LOGS_FAILED = '无法打开日志目录';
const UNINSTALL_TITLE = '卸载后台服务';
const UNINSTALL_MESSAGE = '卸载后宿主停止运行，Routine 也不再执行；数据与日志会保留。确定卸载并退出 Dailybot？';
const UNINSTALL_ACCEPT = '卸载';
const UNINSTALL_CANCEL = '取消';
const UNINSTALLED_PREFIX = '后台服务已卸载。数据仍保留在：';
const TAKEOVER_TITLE = '由客户端托管宿主';
const TAKEOVER_MESSAGE = '后台服务目前由仓库托管。将改由客户端托管宿主，数据目录与局域网设置保持不变。';
const TAKEOVER_ACCEPT = '由客户端托管';
const TAKEOVER_DECLINE = '退出';
const NOT_ALLOWED = '不允许的命令';
const CHECKING = '正在检查后台服务…';
const RELAUNCH_FAILED_LOG = 'the previous version could not be opened';
const UPDATE_ACTION_FAILED_LOG = 'an update action stopped with an unexpected error';
const NOTIFICATION_SETTINGS_FAILED_LOG = 'the notification settings could not be opened';
const APP_PACKAGE = 'package.json';
const LAUNCH_FAILED_TITLE = 'Dailybot 无法启动';
const ACCEPTANCE_CONFIG_INVALID = '这个验收构建的数据目录配置无效，请重新构建';

function identity(): ShellIdentity {
  try {
    return shellIdentity(JSON.parse(readFileSync(join(app.getAppPath(), APP_PACKAGE), 'utf8')), homedir());
  } catch {
    // Only an acceptance build made with a bad home gets here; a release build never sets the field.
    dialog.showErrorBox(LAUNCH_FAILED_TITLE, ACCEPTANCE_CONFIG_INVALID);
    app.exit(1);
    throw new Error(ACCEPTANCE_CONFIG_INVALID);
  }
}

const { home, serviceLabel, feedUrl } = identity();
const logDir = join(home, LOG_DIR);
// Callers pass fixed texts only, never an error's message.
const log = (line: string): void => {
  console.error(line);
  appendClientLog(logDir, line, new Date());
};
const updatesRoot = join(home, UPDATES_DIR);

/** Packaged, the payload is always Resources/host, canonicalized as ServiceManager stores it. */
function payloadRoot(): string | null {
  if (!app.isPackaged) return process.env[PAYLOAD_ENV] || null;
  const root = join(process.resourcesPath, PAYLOAD_RESOURCE);
  try {
    return realpathSync(root);
  } catch {
    return root;
  }
}

/** The first ancestor of the executable that is an app bundle. */
function appBundle(executable: string): string | null {
  for (let path = executable; path !== dirname(path); path = dirname(path)) {
    if (path.endsWith(APP_EXTENSION)) return path;
  }
  return null;
}

/** Another install's host on the port counts as no answer (probe_own_health in host.rs). */
async function ownHealth(port: number, instance: string | null): Promise<HealthSummary | null> {
  const found = await probeHealth(port);
  return found !== null && sameInstall(found.instance, instance) ? found : null;
}

function notifyText(text: string): void {
  if (Notification.isSupported()) new Notification({ title: NOTIFY_TITLE, body: text }).show();
}

/** Shown notifications are kept referenced so their click still arrives after garbage collection would run. */
const shownNotifications = new Set<Notification>();

const notifier: Notifier = {
  show(item, onClick) {
    return new Promise<Delivery>((resolve) => {
      const notification = new Notification({ title: item.title, body: item.body });
      let settled = false;
      const settle = (delivery: Delivery): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(delivery);
      };
      const timer = setTimeout(() => settle('noAnswer'), NOTIFICATION_WAIT_MS);
      shownNotifications.add(notification);
      notification.on('show', () => settle('sent'));
      notification.on('failed', () => {
        shownNotifications.delete(notification);
        settle('failed');
      });
      notification.on('click', () => {
        shownNotifications.delete(notification);
        onClick(item.botId);
      });
      notification.on('close', () => shownNotifications.delete(notification));
      notification.show();
    });
  },
};

/** Host failures leave as their safe text only: updates/apply.ts shows the reason it is given. */
async function safely<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    throw new Error(hostErrorText(error));
  }
}

function applyHost(manager: () => ServiceManager): ApplyHost {
  return {
    async stop() {
      const status = await safely(() => manager().stop());
      if (status.running) throw new Error(STOP_INCOMPLETE);
    },
    async start() {
      await safely(() => manager().start());
    },
  };
}

/** Like startup without its dialogs: a service this app does not own is not taken over while settling an update. */
function recoverHost(manager: () => ServiceManager, root: string, stop: () => Promise<void>): RecoverHost {
  return {
    stop,
    async bringUp() {
      const service = manager();
      const status = await service.status();
      const decision = decideStartup(status, root);
      let serving = status;
      if (decision.kind === 'start') {
        serving = await service.start();
      } else if (decision.kind === 'install') {
        const dataDir = decision.dataDir === null ? {} : { dataDir: decision.dataDir };
        serving = (await service.install({ lan: decision.lan, importChoice: 'skip', ...dataDir })).status;
      } else if (decision.kind !== 'ready') {
        throw new ServiceError(NOT_OURS);
      }
      return { port: serving.port, instance: serving.instance };
    },
    waitHealthy: (port, instance, timeoutMs) => waitHealthy(() => ownHealth(port, instance), timeoutMs),
  };
}

async function confirmTakeover(): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: TAKEOVER_TITLE,
    message: TAKEOVER_MESSAGE,
    buttons: [TAKEOVER_ACCEPT, TAKEOVER_DECLINE],
    defaultId: 0,
    cancelId: 1,
  });
  return response === 0;
}

function openNotificationSettings(): void {
  spawn(OPEN_COMMAND, [NOTIFICATION_SETTINGS_URL], { stdio: 'ignore' }).on('error', () => log(NOTIFICATION_SETTINGS_FAILED_LOG));
}

function openLogs(): void {
  const showError = (): void => {
    void dialog.showMessageBox({ type: 'error', message: LOGS_FAILED });
  };
  try {
    mkdirSync(logDir, { recursive: true });
    spawn(OPEN_COMMAND, [logDir], { stdio: 'ignore' }).on('error', showError);
  } catch {
    showError();
  }
}

async function uninstall(manager: () => ServiceManager): Promise<void> {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: UNINSTALL_TITLE,
    message: UNINSTALL_MESSAGE,
    buttons: [UNINSTALL_ACCEPT, UNINSTALL_CANCEL],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return;
  let dataDir: string;
  try {
    ({ dataDir } = await manager().uninstall());
  } catch (error) {
    await dialog.showMessageBox({ type: 'error', title: UNINSTALL_TITLE, message: hostErrorText(error) });
    return;
  }
  await dialog.showMessageBox({ type: 'info', title: UNINSTALL_TITLE, message: `${UNINSTALLED_PREFIX}${dataDir}` });
  app.exit(0);
}

function start(): void {
  // Nothing the pages ask for (camera, notifications, location …) is granted through the web layer.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const root = payloadRoot();
  const manager = root === null ? null : serviceManager(root, home, serviceLabel);
  const requireManager = (): ServiceManager => {
    if (manager === null) throw new ServiceError(PAYLOAD_MISSING);
    return manager;
  };
  const bundle = appBundle(process.execPath);
  // Development runs and copies outside Applications do not check or settle installed updates.
  const roots: UpdateRoots | null = updatesEnabled(app.isPackaged, bundle, root) ? { updatesRoot, bundle, logDir } : null;
  const uiRoot = shellUiDir();
  const ignoreFailure = (): void => log(UPDATE_ACTION_FAILED_LOG);
  let hostState: HostState =
    root === null ? { phase: 'failed', error: PAYLOAD_MISSING, logDir } : { phase: 'starting', message: CHECKING };
  let startupBusy = false;

  const checkNow = (): void => {
    if (controller === null) {
      void dialog.showMessageBox({ type: 'info', title: CHECK_UPDATES_TITLE, message: NOT_IN_BUNDLE });
      return;
    }
    void controller.refresh(true).catch(ignoreFailure);
  };
  const actions: MenuActions = {
    logs: openLogs,
    updateStatus: () => void controller?.openPrompt().catch(ignoreFailure),
    checkUpdates: checkNow,
    updateSettings: () => windows.openSettings(),
    webSettings: () => windows.openWebSettings(),
    shortcut: action => windows.runShortcut(action),
    uninstall: () => void uninstall(requireManager),
  };
  const menu = Menu.buildFromTemplate(appMenuTemplate(actions, roots === null ? NOT_IN_BUNDLE : CHECKING_UPDATES));

  const runClientAction = (action: ClientAction): void => {
    if (action === 'check-updates') checkNow();
    else if (action === 'update-settings') windows.openSettings();
    else openNotificationSettings();
  };

  const ui: UpdateUi = {
    setStatus: (message, actionable) => updateMenuStatus(menu, message, actionable, progress?.active() ?? false),
    notify: notifyText,
    ask: (info) => windows.ask(info),
    info: (title, text) => void dialog.showMessageBox({ type: 'info', title, message: text }),
    error: async (title, text) => {
      await dialog.showMessageBox({ type: 'error', title, message: text });
    },
    focusPrompt: () => windows.focusPrompt(),
    showProgress: () => windows.showProgress(),
    progressVisible: () => windows.progressVisible(),
  };
  const host = applyHost(requireManager);
  const progress = roots === null ? null : new ApplyProgress((state, text) => controller?.progressChanged(state, text));
  const controller = roots === null || progress === null ? null : new UpdateController({
    ...electronUpdater(log, feedUrl),
    host,
    ui,
    progress,
    roots,
    current: app.getVersion(),
    async activeTasks() {
      try {
        const status = await requireManager().status();
        return (await ownHealth(status.port, status.instance))?.activeTasks ?? null;
      } catch {
        return null;
      }
    },
    dataDir: async () => (await requireManager().status()).dataDir,
    now: () => new Date(),
    log,
  });

  const runCommand = async (command: string, args: unknown): Promise<unknown> => {
    switch (command) {
      case 'host_state':
        return hostState;
      case 'retry_startup':
        beginStartup();
        return null;
      case 'update_channel':
        return { version: app.getVersion(), downloadUrl: DOWNLOAD_URL };
      case 'open_download':
        await shell.openExternal(DOWNLOAD_URL);
        return null;
      case 'update_progress':
        return progress?.snapshot() ?? null;
      case 'cancel_update':
        return controller?.cancel() ?? false;
      case 'update_prompt':
        return windows.promptInfo;
      case 'answer_update_prompt':
        windows.answerPrompt(answerPromptArgs(args));
        return null;
      case 'open_update_notes':
        windows.openUpdateNotes();
        return null;
      default:
        throw new Error(NOT_ALLOWED);
    }
  };
  // The sender is checked before anything runs. Command errors come back as values so the page shows the shell's
  // fixed text without Electron's "Error invoking remote method" wrapper; other errors read as a fixed retry line.
  ipcMain.handle(CHANNEL, async (event, command: unknown, args: unknown) => {
    const sender = event.senderFrame?.url ?? '';
    if (typeof command !== 'string' || !commandAllowed(command, sender, uiRoot)) throw new Error(NOT_ALLOWED);
    try {
      return { ok: true, value: await runCommand(command, args) };
    } catch (error) {
      return { ok: false, error: commandErrorText(error) };
    }
  });

  const windows = new ShellWindows({
    clientAction: runClientAction,
    focused: () => void controller?.showResult().catch(ignoreFailure),
    log,
  });
  Menu.setApplicationMenu(menu);
  app.on('second-instance', () => windows.showMain());
  app.on('activate', () => windows.showMain());
  app.on('before-quit', () => windows.markQuitting());
  // quitAndInstall closes every window before before-quit fires; hide-on-close would cancel each close and the
  // install would never run, leaving the host stopped. Squirrel emits this only once the update is staged.
  nativeUpdater.on('before-quit-for-update', () => windows.markQuitting());

  // The lock goes before the previous app opens; a failed open takes it back so this run stays the only one.
  let lockReleased = false;
  const relauncher: Relauncher = {
    releaseLock() {
      app.releaseSingleInstanceLock();
      lockReleased = true;
    },
    open(target) {
      const opened = spawnSync(OPEN_COMMAND, [OPEN_NEW_INSTANCE, target], { stdio: 'ignore' });
      if (opened.error !== undefined || opened.status !== 0) throw new Error(RELAUNCH_FAILED_LOG);
    },
    exit: () => app.exit(0),
  };

  const recover = async (notice: (message: string) => void): Promise<boolean> => {
    // `roots` is null unless the updater installed this app; then there is no update to settle.
    const stepNotice = (step: RecoveryNotice): void => notice(noticeMessage(step));
    const reviving = recoverHost(requireManager, root ?? '', host.stop);
    const now = timestamp(new Date());
    const recovery = await recoverAtStart(roots, reviving, app.getVersion(), now, stepNotice, relauncher);
    if (recovery.kind === 'relaunch') return false;
    if (controller !== null) {
      // Also picks up a result an earlier run never got to show.
      controller.showResultLine();
      if (windows.anyFocused()) void controller.showResult().catch(ignoreFailure);
    }
    if (recovery.kind === 'halt') {
      if (lockReleased) {
        log(RELAUNCH_FAILED_LOG);
        app.requestSingleInstanceLock();
        lockReleased = false;
      }
      throw new ServiceError(recovery.message);
    }
    if (recovery.message !== null) ui.notify(recovery.message);
    // Checks start once an update is settled, before the host is up (startup.rs).
    controller?.schedule((run, ms) => setTimeout(run, ms));
    return true;
  };

  const notifications: NotificationDeps = {
    permission: app.isPackaged ? 'unknown' : 'unsupported',
    notifier,
    onClick: (botId) => windows.openChat(botId),
    probe: ownHealth,
    log,
  };
  const ports = (service: ServiceManager): StartupPorts => ({
    manager: service,
    recover,
    confirmTakeover,
    probe: ownHealth,
    openHost: (port) => windows.openHost(port),
    onReady: (port, instance) => startNotifications(port, instance, notifications),
    setState: (state) => {
      hostState = state;
    },
    quit: () => app.quit(),
    logDir,
  });

  /** A call while the flow runs (the page's retry) is ignored, as startup.rs `busy` did. */
  function beginStartup(): void {
    if (startupBusy || root === null || manager === null) return;
    startupBusy = true;
    void runStartup(root, ports(manager)).finally(() => {
      startupBusy = false;
    });
  }

  beginStartup();
}

if (process.argv.includes(READER_SWITCH)) {
  void runPublicReader();
} else {
  // Set before the lock: the single-instance lock file lives in userData.
  app.setPath('userData', clientProfileDir(home));
  if (app.requestSingleInstanceLock()) void app.whenReady().then(start);
  else app.quit();
}
