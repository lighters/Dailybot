/**
 * Keyboard shortcuts of the page and of the Mac client's menu (Design.md 快捷键). One table, so the menu shows the
 * same keys under the same names as the page handles; tests/shortcuts.test.ts checks the menu and Design.md.
 */
export type ShortcutAction = 'new-assistant' | 'search-assistants' | 'toggle-sidebar' | 'find-in-chat' | 'settings';

export interface Shortcut {
  action: ShortcutAction;
  /** Pressed with ⌘ on a Mac and Ctrl elsewhere. */
  key: string;
  /** The menu entry's name; the page's own control for it carries the same name. */
  label: string;
}

export const SHORTCUTS: readonly Shortcut[] = [
  { action: 'new-assistant', key: 'n', label: '新建助手' },
  { action: 'search-assistants', key: 'k', label: '搜索助手' },
  { action: 'toggle-sidebar', key: 'b', label: '展开或收起助手列表' },
  { action: 'find-in-chat', key: 'f', label: '在聊天中查找' },
  { action: 'settings', key: ',', label: '设置…' },
];

export interface KeyPress {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
  repeat?: boolean;
}

// Some browsers report a key that an input method takes as keyCode 229 without setting isComposing.
const IME_KEY_CODE = 229;

/** Whether an input method is composing with this key: Escape or Enter then ends the composition, nothing else. */
export function composing(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return Boolean(event.isComposing) || event.keyCode === IME_KEY_CODE;
}

/** Electron's name for the key, as the menu shows it. */
export function accelerator(shortcut: Shortcut): string {
  return `CmdOrCtrl+${shortcut.key.toUpperCase()}`;
}

/**
 * The action a key press asks for, once per press: a held key's repeats do nothing. While an input method composes,
 * its keys are its own. On a Mac only ⌘ counts: Ctrl+B and Ctrl+F move the caret in text fields there.
 */
export function shortcutFor(event: KeyPress, mac: boolean): ShortcutAction | undefined {
  if (event.repeat || composing(event)) return undefined;
  const command = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!command || event.shiftKey || event.altKey) return undefined;
  return SHORTCUTS.find(shortcut => shortcut.key === event.key.toLowerCase())?.action;
}

/** How a control names its shortcut: a hint for its tooltip and the value of aria-keyshortcuts. */
export function shortcutKeys(action: ShortcutAction, mac: boolean): { hint: string; aria: string } {
  const key = (SHORTCUTS.find(entry => entry.action === action)?.key ?? '').toUpperCase();
  return mac ? { hint: `⌘${key}`, aria: `Meta+${key}` } : { hint: `Ctrl+${key}`, aria: `Control+${key}` };
}

/** Whether this page runs on a Mac, where the shortcuts use ⌘. */
export function onMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.userAgent);
}

/** Run in the Mac client's page when a menu entry is clicked: the same key press, so both take one path. */
export function shortcutScript(action: ShortcutAction): string {
  const shortcut = SHORTCUTS.find(entry => entry.action === action);
  const init = JSON.stringify({ key: shortcut?.key ?? '', metaKey: true, bubbles: true, cancelable: true });
  return `window.dispatchEvent(new KeyboardEvent('keydown', ${init}))`;
}
