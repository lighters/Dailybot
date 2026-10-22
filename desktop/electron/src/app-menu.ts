// The macOS app menu. Kept apart from tray.ts, which loads Electron itself, so tests can read the template.
import type { MenuItemConstructorOptions } from 'electron';
import { SHORTCUTS, accelerator, type Shortcut, type ShortcutAction } from '../../../src/contracts/shortcuts';

export const MENU_CHECK_UPDATES = 'check-updates';
export const MENU_UPDATE_SETTINGS = 'update-settings';
export const CHECK_UPDATES_LABEL = '检查更新';
export const UPDATE_SETTINGS_LABEL = '更新设置…';
const MENU_SETTINGS = 'settings';

export interface MenuActions {
  open(): void;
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
  quit(): void;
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

/** The default macOS menu with 检查更新, 更新设置… and 设置… (⌘,) after "About Dailybot", and the page shortcuts. */
export function appMenuTemplate(actions: MenuActions): MenuItemConstructorOptions[] {
  const settings = shortcut('settings');
  return [
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        { id: MENU_CHECK_UPDATES, label: CHECK_UPDATES_LABEL, click: actions.checkUpdates },
        { id: MENU_UPDATE_SETTINGS, label: UPDATE_SETTINGS_LABEL, click: actions.updateSettings },
        // Registered: setting the page's hash twice is harmless, and ⌘, then also works from the update windows.
        { id: MENU_SETTINGS, label: settings.label, accelerator: accelerator(settings), click: actions.webSettings },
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
