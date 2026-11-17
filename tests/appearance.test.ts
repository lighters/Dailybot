import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyTheme,
  appearancePalettes,
  readAppearance,
  readTheme,
  saveAppearance,
  saveTheme,
  selectedPalette,
} from '../web/src/theme';

function storage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); },
    clear: () => data.clear(),
    key: index => [...data.keys()][index] ?? null,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('device appearance preferences', () => {
  it('preserves the old dark preference while defaulting both palettes to Dailybot', () => {
    vi.stubGlobal('localStorage', storage());
    localStorage.setItem('dailybot.theme', 'dark');
    expect(readTheme()).toBe('dark');
    expect(readAppearance()).toEqual({ light: 'dailybot', dark: 'dailybot', custom: [] });
  });

  it('remembers independent palettes and falls back when a selected custom theme is absent', () => {
    vi.stubGlobal('localStorage', storage());
    expect(saveAppearance({ light: 'grove', dark: 'ocean', custom: [] })).toBe(true);
    expect(readAppearance()).toMatchObject({ light: 'grove', dark: 'ocean' });
    expect(selectedPalette(readAppearance(), 'light').id).toBe('grove');
    localStorage.setItem('dailybot.appearance', JSON.stringify({ version: 1, light: 'missing', dark: 'iris', custom: [] }));
    expect(readAppearance()).toMatchObject({ light: 'dailybot', dark: 'iris' });
  });

  it('rejects corrupted storage and custom color injection without breaking startup', () => {
    vi.stubGlobal('localStorage', storage());
    localStorage.setItem('dailybot.appearance', 'not json');
    expect(readAppearance().light).toBe('dailybot');
    localStorage.setItem('dailybot.appearance', JSON.stringify({
      version: 1, light: 'custom-x', dark: 'ocean', custom: [{
        id: 'custom-x', name: 'Bad', light: { background: 'url(https://example.invalid)', accent: '#123456' },
        dark: { background: '#101010', accent: '#abcdef' },
      }],
    }));
    const preferences = readAppearance();
    expect(preferences.custom).toEqual([]);
    expect(preferences.light).toBe('dailybot');
    expect(preferences.dark).toBe('ocean');
    expect(appearancePalettes(preferences)).toHaveLength(6);
  });

  it('reports blocked saves and keeps a usable default on blocked reads', () => {
    const blocked = storage();
    blocked.getItem = () => { throw new Error('blocked'); };
    blocked.setItem = () => { throw new Error('blocked'); };
    vi.stubGlobal('localStorage', blocked);
    expect(saveAppearance({ light: 'dailybot', dark: 'dailybot', custom: [] })).toBe(false);
    expect(saveTheme('light')).toBe(false);
    expect(readAppearance().custom).toEqual([]);
  });

  it('applies the system-selected palette and clears its colors when returning to the default', () => {
    const styles = new Map<string, string>();
    const root = {
      dataset: {} as Record<string, string>,
      style: {
        setProperty: (key: string, value: string) => { styles.set(key, value); },
        removeProperty: (key: string) => { styles.delete(key); },
      },
    };
    vi.stubGlobal('document', { documentElement: root });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    vi.stubGlobal('localStorage', storage());
    applyTheme('system', { light: 'grove', dark: 'ocean', custom: [] });
    expect(root.dataset.theme).toBeUndefined();
    expect(root.dataset.palette).toBe('ocean');
    expect(styles.has('--conversation-bg')).toBe(true);
    expect(styles.has('--accent')).toBe(true);
    expect(styles.has('--rail')).toBe(false);
    applyTheme('light', { light: 'dailybot', dark: 'ocean', custom: [] });
    expect(root.dataset.theme).toBe('light');
    expect(root.dataset.palette).toBe('dailybot');
    expect(styles.size).toBe(0);
  });
});
