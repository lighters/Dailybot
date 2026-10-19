import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTheme, readTheme, saveTheme, THEME_LABELS } from '../web/src/theme';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: key => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('appearance preference', () => {
  it('round-trips the chosen appearance and defaults to following the system', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    expect(readTheme()).toBe('system');
    saveTheme('dark');
    expect(readTheme()).toBe('dark');
    localStorage.setItem('dailybot.theme', 'sepia');
    expect(readTheme()).toBe('system');
  });

  it('follows the system when browser storage is blocked', () => {
    const blocked = memoryStorage();
    blocked.getItem = () => { throw new Error('blocked'); };
    blocked.setItem = () => { throw new Error('blocked'); };
    vi.stubGlobal('localStorage', blocked);
    expect(readTheme()).toBe('system');
    expect(() => saveTheme('light')).not.toThrow();
  });

  it('cycles system, light and dark with Chinese labels', () => {
    expect([nextTheme('system'), nextTheme('light'), nextTheme('dark')]).toEqual(['light', 'dark', 'system']);
    expect(THEME_LABELS).toEqual({ system: '跟随系统', light: '浅色', dark: '深色' });
  });
});
