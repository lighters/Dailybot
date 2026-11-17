import {
  BUILTIN_PALETTES,
  DEFAULT_PALETTE_ID,
  PALETTE_LIMITS,
  importPalette,
  paletteTokens,
  type ColorMode,
  type ThemePalette,
} from './theme-palettes';

export type Theme = 'system' | 'light' | 'dark';
export type AppearancePreferences = { light: string; dark: string; custom: ThemePalette[] };

const THEME_KEY = 'dailybot.theme';
const APPEARANCE_KEY = 'dailybot.appearance';
const APPEARANCE_VERSION = 1;
export const THEMES: readonly Theme[] = ['system', 'light', 'dark'];
export const THEME_LABELS: Record<Theme, string> = { system: '跟随系统', light: '浅色', dark: '深色' };

function defaultAppearance(): AppearancePreferences {
  return { light: DEFAULT_PALETTE_ID, dark: DEFAULT_PALETTE_ID, custom: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function appearancePalettes(preferences: AppearancePreferences): readonly ThemePalette[] {
  return [...BUILTIN_PALETTES, ...preferences.custom];
}

export function selectedPalette(preferences: AppearancePreferences, mode: ColorMode): ThemePalette {
  return appearancePalettes(preferences).find(palette => palette.id === preferences[mode]) ?? BUILTIN_PALETTES[0];
}

export function readTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return THEMES.find(theme => theme === stored) ?? 'system';
  } catch {
    return 'system';
  }
}

export function saveTheme(theme: Theme): boolean {
  try {
    localStorage.setItem(THEME_KEY, theme);
    return true;
  } catch {
    return false;
  }
}

export function readAppearance(): AppearancePreferences {
  try {
    const stored = localStorage.getItem(APPEARANCE_KEY);
    if (!stored || stored.length > PALETTE_LIMITS.importBytes * PALETTE_LIMITS.customCount) return defaultAppearance();
    const value: unknown = JSON.parse(stored);
    if (!isRecord(value) || value.version !== APPEARANCE_VERSION || !Array.isArray(value.custom)) return defaultAppearance();
    const custom: ThemePalette[] = [];
    for (const item of value.custom.slice(0, PALETTE_LIMITS.customCount)) {
      if (!isRecord(item) || typeof item.id !== 'string' || !/^custom-[a-z0-9-]{1,64}$/u.test(item.id)) continue;
      if (custom.some(palette => palette.id === item.id)) continue;
      try {
        custom.push(importPalette(JSON.stringify({ ...item, version: APPEARANCE_VERSION }), item.id));
      } catch {
        // A corrupt local theme is omitted, and selections referring to it fall back to Dailybot.
      }
    }
    const preferences = { light: '', dark: '', custom };
    const palettes = appearancePalettes(preferences);
    preferences.light = palettes.find(palette => palette.id === value.light)?.id ?? DEFAULT_PALETTE_ID;
    preferences.dark = palettes.find(palette => palette.id === value.dark)?.id ?? DEFAULT_PALETTE_ID;
    return preferences;
  } catch {
    return defaultAppearance();
  }
}

export function saveAppearance(preferences: AppearancePreferences): boolean {
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ version: APPEARANCE_VERSION, ...preferences }));
    return true;
  } catch {
    return false;
  }
}

export function resolvedMode(theme: Theme): ColorMode {
  if (theme !== 'system') return theme;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(theme: Theme, preferences = readAppearance()): void {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  const mode = resolvedMode(theme);
  const palette = selectedPalette(preferences, mode);
  root.dataset.palette = palette.id;
  const tokens = paletteTokens(palette[mode], mode);
  for (const [name, value] of Object.entries(tokens)) {
    if (palette.id === DEFAULT_PALETTE_ID) root.style.removeProperty(name);
    else root.style.setProperty(name, value);
  }
}
