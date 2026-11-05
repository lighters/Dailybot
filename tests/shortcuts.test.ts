import { readFileSync } from 'node:fs';
import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';
import { appMenuTemplate, type MenuActions } from '../desktop/electron/src/app-menu';
import {
  SHORTCUTS, accelerator, composing, shortcutFor, shortcutKeys, shortcutScript, type KeyPress, type ShortcutAction,
} from '../src/contracts/shortcuts';
import { RailNewMenu, Sidebar } from '../web/src/Sidebar';

const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({
  key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...extra,
});
const command = (key: string, extra: Partial<KeyPress> = {}) => press(key, { metaKey: true, ...extra });

// One table for the page and the Mac client's menu (Design.md 快捷键), after Grok Bot's: ⌘N new, ⌘K search,
// ⌘B the sidebar, ⌘F find in the chat, ⌘, settings.
describe('shortcut keys', () => {
  it('maps ⌘ with a letter to its action on a Mac', () => {
    expect(shortcutFor(command('b'), true)).toBe('toggle-sidebar');
    expect(shortcutFor(command('n'), true)).toBe('new-assistant');
    expect(shortcutFor(command('k'), true)).toBe('search-assistants');
    expect(shortcutFor(command('f'), true)).toBe('find-in-chat');
    expect(shortcutFor(command(','), true)).toBe('settings');
    expect(shortcutFor(command('B'), true)).toBe('toggle-sidebar');
  });

  it('uses Ctrl elsewhere, and leaves Ctrl alone on a Mac, where text fields use it to move the caret', () => {
    expect(shortcutFor(press('b', { ctrlKey: true }), false)).toBe('toggle-sidebar');
    expect(shortcutFor(press('b', { ctrlKey: true }), true)).toBeUndefined();
    expect(shortcutFor(command('b'), false)).toBeUndefined();
  });

  it('ignores other keys and combinations with Shift or Option', () => {
    expect(shortcutFor(command('j'), true)).toBeUndefined();
    expect(shortcutFor(press('b'), true)).toBeUndefined();
    expect(shortcutFor(command('b', { shiftKey: true }), true)).toBeUndefined();
    expect(shortcutFor(command('b', { altKey: true }), true)).toBeUndefined();
  });

  it('acts once for a held key, not on every repeat', () => {
    expect(shortcutFor(command('b', { repeat: true }), true)).toBeUndefined();
  });

  it('tells a key an input method is composing, so Escape there ends the composition and closes nothing', () => {
    expect(composing({ isComposing: true })).toBe(true);
    expect(composing({ keyCode: 229 })).toBe(true);
    expect(composing({ isComposing: false, keyCode: 27 })).toBe(false);
  });

  it('does nothing while an input method is composing', () => {
    expect(shortcutFor(command('b', { isComposing: true }), true)).toBeUndefined();
    expect(shortcutFor(command('b', { keyCode: 229 }), true)).toBeUndefined();
  });
});

describe('controls name their shortcut', () => {
  it('shows ⌘ on a Mac and Ctrl elsewhere, for tooltips and screen readers', () => {
    expect(shortcutKeys('toggle-sidebar', true)).toEqual({ hint: '⌘B', aria: 'Meta+B' });
    expect(shortcutKeys('new-assistant', false)).toEqual({ hint: 'Ctrl+N', aria: 'Control+N' });
  });

  it('marks the rail toggle, the rail search and the 新建助手 menu item with their keys', () => {
    const renderRail = (open: boolean) => renderToStaticMarkup(createElement(Sidebar, {
      bots: [], activity: {}, unseen: {}, selected: '', open, showAll: false,
      status: { text: '模拟模式', tone: 'simulation' as const },
      onSelect: noop, onCreate: noop, onCreateGroup: noop, onOpenSettings: noop, resultsOpen: false, unreadResults: 0,
      pendingPanelOpen: false, pendingCount: 0, onOpenPending: noop, goalsOpen: false, onOpenGoals: noop,
      onOpenResults: noop,
      onBotAction: noop, expanded: false, onToggleExpanded: noop, searchRef: createRef<HTMLInputElement>(), mac: true,
    }));
    const html = renderRail(false);
    const drawer = renderRail(true);
    expect(html).toMatch(/aria-label="展开助手列表"[^>]*aria-keyshortcuts="Meta\+B"|aria-keyshortcuts="Meta\+B"[^>]*aria-label="展开助手列表"/u);
    expect(drawer).toMatch(/aria-keyshortcuts="Meta\+K"/u);
    expect(drawer).toMatch(/aria-label="关闭 Bot 列表"[^>]*aria-keyshortcuts="Escape"/u);
    expect(html).toContain('（⌘B）');
    // The rail button reads 新建 and opens the menu; ⌘N belongs to the 新建助手 item, which it opens without the menu.
    const menu = renderToStaticMarkup(createElement(RailNewMenu, {
      newAssistantKeys: shortcutKeys('new-assistant', true), onCreateBot: noop, onCreateGroup: noop,
    }));
    expect(menu).toMatch(/aria-keyshortcuts="Meta\+N"[^>]*>.*新建助手/u);
    expect(menu).toContain('⌘N');
  });
});

describe('Design.md shortcut table', () => {
  const design = readFileSync(new URL('../Design.md', import.meta.url), 'utf8');
  const section = design.split('## 快捷键')[1]?.split('\n## ')[0] ?? '';

  it('lists every shortcut with its key and the name the menu uses', () => {
    expect(section).not.toBe('');
    for (const shortcut of SHORTCUTS) {
      expect(section).toContain(`| ⌘${shortcut.key.toUpperCase()} | ${shortcut.label} |`);
    }
  });
});

type Item = MenuItemConstructorOptions;
const calls: ShortcutAction[] = [];
const noop = () => {};
const actions: MenuActions = {
  open: noop, logs: noop, updateStatus: noop, checkUpdates: noop, updateSettings: noop, webSettings: noop,
  uninstall: noop, quit: noop, shortcut: action => calls.push(action),
};
function items(template: Item[]): Item[] {
  return template.flatMap(item => [item, ...(Array.isArray(item.submenu) ? items(item.submenu) : [])]);
}

describe('Mac client menu', () => {
  const all = items(appMenuTemplate(actions));

  it('shows each shortcut under the same name and key as the page', () => {
    for (const shortcut of SHORTCUTS) {
      const item = all.find(entry => entry.label === shortcut.label);
      expect(item?.accelerator, shortcut.label).toBe(accelerator(shortcut));
    }
  });

  it('leaves the keys to the page, so one press is handled once; ⌘, also works from the update windows', () => {
    for (const shortcut of SHORTCUTS) {
      const item = all.find(entry => entry.label === shortcut.label);
      expect(item?.registerAccelerator, shortcut.label).toBe(shortcut.action === 'settings' ? undefined : false);
    }
  });

  it('runs the page action when an entry is clicked', () => {
    calls.length = 0;
    for (const shortcut of SHORTCUTS.filter(entry => entry.action !== 'settings')) {
      const item = all.find(entry => entry.label === shortcut.label);
      (item?.click as (() => void) | undefined)?.();
    }
    expect(calls).toEqual(SHORTCUTS.filter(entry => entry.action !== 'settings').map(entry => entry.action));
  });
});

describe('menu script', () => {
  it('replays the key in the page, so a menu click and a key press take the same path', () => {
    for (const shortcut of SHORTCUTS) {
      const sent: KeyPress[] = [];
      class FakeKeyboardEvent {
        constructor(readonly type: string, init: Partial<KeyPress>) {
          sent.push(press(init.key ?? '', init));
        }
      }
      const fakeWindow = { dispatchEvent: () => true };
      new Function('window', 'KeyboardEvent', shortcutScript(shortcut.action))(fakeWindow, FakeKeyboardEvent);
      expect(sent.map(event => shortcutFor(event, true))).toEqual([shortcut.action]);
    }
  });
});
