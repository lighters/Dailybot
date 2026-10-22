// Menu bar entry and app menu, ported from the removed Tauri shell's tray.rs: host state, version, update status and
// checks, logs, uninstalling the background service and quitting. The update entries are also in the app menu,
// since a menu bar icon can sit behind the notch. Quitting only closes the client; the launchd host keeps running.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Menu, Tray, app, dialog, nativeImage, type MenuItemConstructorOptions } from 'electron';
import type { ServiceManager } from '../../../src/service/manager';
import { hostErrorText, type HealthSummary } from './host';

const TRAY_ICON = 'tray-template.png';
// The file is 36 px for Retina menu bars; read as 2x it shows at 18 pt like the other menu bar icons.
const TRAY_ICON_SCALE = 2;
const HOST_REFRESH_INTERVAL_MS = 15_000;
const OPEN_COMMAND = '/usr/bin/open';

const MENU_STATUS = 'status';
const MENU_VERSION = 'version';
const MENU_UPDATE_STATUS = 'update-status';
const MENU_CHECK_UPDATES = 'check-updates';
const MENU_UPDATE_SETTINGS = 'update-settings';
const MENU_SETTINGS = 'settings';
const MENU_OPEN = 'open';
const MENU_LOGS = 'logs';
const MENU_UNINSTALL = 'uninstall';
const MENU_QUIT = 'quit';

const TOOLTIP = 'Dailybot';
const VERSION_PREFIX = '版本 ';
const CHECK_UPDATES_LABEL = '检查更新';
const UPDATE_SETTINGS_LABEL = '更新设置…';
const SETTINGS_LABEL = '设置…';
const SETTINGS_SHORTCUT = 'CmdOrCtrl+,';
const OPEN_LABEL = '打开 Dailybot';
const LOGS_LABEL = '打开日志目录';
const UNINSTALL_LABEL = '卸载后台服务…';
const QUIT_LABEL = '退出';
const LOGS_FAILED = '无法打开日志目录';
const UNINSTALL_TITLE = '卸载后台服务';
const UNINSTALL_MESSAGE = '卸载后宿主停止运行，Routine 也不再执行；数据与日志会保留。确定卸载并退出 Dailybot？';
const UNINSTALL_ACCEPT = '卸载';
const UNINSTALL_CANCEL = '取消';
const UNINSTALLED_PREFIX = '后台服务已卸载。数据仍保留在：';

export type HostLabel = 'starting' | 'running' | 'stopped' | 'failed';
export type HostProbe = (port: number, instance: string | null) => Promise<HealthSummary | null>;

const HOST_LABELS: Record<HostLabel, string> = {
  starting: '宿主：启动中',
  running: '宿主：运行中',
  stopped: '宿主：已停止',
  failed: '宿主：异常',
};

export interface MenuActions {
  open(): void;
  logs(): void;
  /** The "更新到 <版本>" entry. */
  updateStatus(): void;
  checkUpdates(): void;
  updateSettings(): void;
  /** ⌘, : the host page's own settings. */
  webSettings(): void;
  uninstall(): void;
  quit(): void;
}

/** The default macOS menu with 检查更新, 更新设置… and 设置… (⌘,) right after "About Dailybot". */
export function installAppMenu(actions: MenuActions): void {
  const template: MenuItemConstructorOptions[] = [
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        { id: MENU_CHECK_UPDATES, label: CHECK_UPDATES_LABEL, click: actions.checkUpdates },
        { id: MENU_UPDATE_SETTINGS, label: UPDATE_SETTINGS_LABEL, click: actions.updateSettings },
        { id: MENU_SETTINGS, label: SETTINGS_LABEL, accelerator: SETTINGS_SHORTCUT, click: actions.webSettings },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * The menu bar entry. macOS does not pick up label changes on a menu that is already set, so every change
 * rebuilds the menu from the current lines.
 */
export class ShellTray {
  private readonly tray: Tray;
  private hostLabel: HostLabel = 'starting';
  private updateText: string;
  private updateEnabled = false;
  private watching = false;

  constructor(
    private readonly actions: MenuActions,
    iconsDir: string,
    updateText: string,
  ) {
    this.updateText = updateText;
    const icon = nativeImage.createFromBuffer(readFileSync(join(iconsDir, TRAY_ICON)), { scaleFactor: TRAY_ICON_SCALE });
    // Black on transparent: macOS tints a template image to match the menu bar.
    icon.setTemplateImage(true);
    this.tray = new Tray(icon);
    this.tray.setToolTip(TOOLTIP);
    this.render();
  }

  setHostLabel(label: HostLabel): void {
    this.hostLabel = label;
    this.render();
  }

  /** `enabled` turns the line into the "更新到 <版本>" entry that opens the update prompt. */
  setUpdateStatus(text: string, enabled: boolean): void {
    this.updateText = text;
    this.updateEnabled = enabled;
    this.render();
  }

  /**
   * Keeps the host line current once the host is up; started at most once per run. `probe` reads another
   * install's host on the port as no answer, so it shows as stopped, never as ours running.
   */
  watchHost(port: number, instance: string | null, probe: HostProbe): void {
    if (this.watching) return;
    this.watching = true;
    const refresh = async (): Promise<void> => {
      const health = await probe(port, instance);
      this.setHostLabel(health === null ? 'stopped' : health.ok ? 'running' : 'failed');
    };
    void refresh();
    setInterval(() => void refresh(), HOST_REFRESH_INTERVAL_MS);
  }

  private render(): void {
    const { actions } = this;
    const template: MenuItemConstructorOptions[] = [
      { id: MENU_STATUS, label: HOST_LABELS[this.hostLabel], enabled: false },
      { id: MENU_VERSION, label: `${VERSION_PREFIX}${app.getVersion()}`, enabled: false },
      { id: MENU_UPDATE_STATUS, label: this.updateText, enabled: this.updateEnabled, click: actions.updateStatus },
      { type: 'separator' },
      { id: MENU_OPEN, label: OPEN_LABEL, click: actions.open },
      { id: MENU_LOGS, label: LOGS_LABEL, click: actions.logs },
      { id: MENU_CHECK_UPDATES, label: CHECK_UPDATES_LABEL, click: actions.checkUpdates },
      { id: MENU_UPDATE_SETTINGS, label: UPDATE_SETTINGS_LABEL, click: actions.updateSettings },
      { type: 'separator' },
      { id: MENU_UNINSTALL, label: UNINSTALL_LABEL, click: actions.uninstall },
      { id: MENU_QUIT, label: QUIT_LABEL, click: actions.quit },
    ];
    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }
}

function logsFailed(): void {
  void dialog.showMessageBox({ type: 'error', message: LOGS_FAILED });
}

/** The service creates the directory on install; it is created here so the entry also works before that. */
export function openLogs(logDir: string): void {
  try {
    mkdirSync(logDir, { recursive: true });
    spawn(OPEN_COMMAND, [logDir], { stdio: 'ignore' }).on('error', logsFailed);
  } catch {
    logsFailed();
  }
}

/** Confirms, removes the launchd service and quits; the data directory and logs stay. */
export async function uninstall(manager: () => Pick<ServiceManager, 'uninstall'>): Promise<void> {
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
