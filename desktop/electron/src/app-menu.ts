import type { MenuItemConstructorOptions } from 'electron';
import { SHORTCUTS, accelerator, type Shortcut, type ShortcutAction } from '../../../src/contracts/shortcuts';

const CHECK_UPDATES_LABEL = '检查更新';
const UPDATE_SETTINGS_LABEL = '更新设置…';
const LOGS_LABEL = '打开日志目录';
const UNINSTALL_LABEL = '卸载后台服务…';
const MENU_SETTINGS = 'settings';
const MENU_UPDATE_STATUS = 'update-status';
const MENU_CHECK_UPDATES = 'check-updates';

interface UpdateMenu {
  getMenuItemById(id: string): Pick<MenuItemConstructorOptions, 'label' | 'enabled'> | null;
}

export interface MenuActions {
  logs(): void;
  /** The "更新到 <版本>" entry. */
  updateStatus(): void;
  checkUpdates(): void;
  updateSettings(): void;
  /** ⌘, : the host page's own settings. */
  webSettings(): void;
  /** A page shortcut chosen from the menu (Design.md 快捷键). */
  shortcut(action: ShortcutAction): void;
  uninstall(): void;
}

function shortcut(action: ShortcutAction): Shortcut {
  const found = SHORTCUTS.find(entry => entry.action === action);
  if (!found) throw new Error(`未知的快捷键：${action}`);
  return found;
}

/**
 * Shown with its key, but the key is left to the page (registerAccelerator: false): the page handles the press
 * itself, also in a browser, and a registered key would run the action a second time.
 */
function pageShortcut(action: ShortcutAction, actions: MenuActions): MenuItemConstructorOptions {
  const entry = shortcut(action);
  return {
    label: entry.label,
    accelerator: accelerator(entry),
    registerAccelerator: false,
    click: () => actions.shortcut(action),
  };
}

export function appMenuTemplate(actions: MenuActions, updateText: string): MenuItemConstructorOptions[] {
  const settings = shortcut('settings');
  return [
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        { id: MENU_UPDATE_STATUS, label: updateText, enabled: false, click: actions.updateStatus },
        { id: MENU_CHECK_UPDATES, label: CHECK_UPDATES_LABEL, click: actions.checkUpdates },
        { label: UPDATE_SETTINGS_LABEL, click: actions.updateSettings },
        // Registered: setting the page's hash twice is harmless, and ⌘, then also works from the update windows.
        { id: MENU_SETTINGS, label: settings.label, accelerator: accelerator(settings), click: actions.webSettings },
        { type: 'separator' },
        { label: LOGS_LABEL, click: actions.logs },
        { label: UNINSTALL_LABEL, click: actions.uninstall },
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
    { role: 'fileMenu', submenu: [pageShortcut('new-assistant', actions), { type: 'separator' }, { role: 'close' }] },
    { role: 'editMenu' },
    {
      role: 'viewMenu',
      submenu: [
        pageShortcut('toggle-sidebar', actions),
        pageShortcut('search-assistants', actions),
        pageShortcut('find-in-chat', actions),
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
}

export function updateMenuStatus(menu: UpdateMenu, message: string, actionable: boolean, updating: boolean): void {
  const status = menu.getMenuItemById(MENU_UPDATE_STATUS);
  const check = menu.getMenuItemById(MENU_CHECK_UPDATES);
  if (status !== null) {
    status.label = message;
    status.enabled = actionable;
  }
  if (check !== null) check.enabled = !updating;
}
