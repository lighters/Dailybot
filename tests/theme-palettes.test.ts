import { readFileSync } from 'node:fs';
import { parseTokens, TOKENS_SOURCE } from '../scripts/sync-tokens.js';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PALETTES,
  DEFAULT_PALETTE_ID,
  PALETTE_LIMITS,
  exportPalette,
  importPalette,
  paletteTokens,
} from '../web/src/theme-palettes';
import type { ColorMode, PaletteColors, ThemePalette } from '../web/src/theme-palettes';

const MODES: ColorMode[] = ['light', 'dark'];
const SURFACES = [
  '--bg', '--surface', '--surface-2', '--surface-3', '--accent-soft', '--warn-soft', '--danger-soft',
  '--conversation-bg', '--conversation-paper', '--conversation-rail', '--conversation-bubble', '--conversation-hover',
];
const TEXT = [
  '--text', '--text-2', '--text-3', '--text-secondary', '--text-tertiary', '--muted',
  '--accent-text', '--warn-text', '--danger-text', '--conversation-text', '--conversation-muted', '--conversation-accent',
];
const EDGES = [
  '--line', '--line-strong', '--fill-muted', '--accent-strong', '--accent-line', '--warn', '--warn-line',
  '--danger', '--danger-line', '--conversation-line',
];
const UI_ALIASES = {
  '--ui-background': '--bg',
  '--ui-foreground': '--text',
  '--ui-muted': '--surface',
  '--ui-muted-foreground': '--text-3',
  '--ui-border': '--line',
  '--ui-input': '--text-3',
  '--ui-primary': '--accent-text',
  '--ui-primary-foreground': '--bg',
  '--ui-destructive': '--danger-text',
  '--ui-ring': '--accent-text',
  '--ui-ring-border': '--accent-text',
};
const COLORS = [...new Set([...SURFACES, ...TEXT, ...EDGES, '--accent', '--ink', '--on-ink', '--on-accent'])];
const HEX = /^#[0-9a-f]{6}$/u;
const IMPORT_ERRORS = [
  '主题文件格式不正确', '不支持的主题版本', '主题名称需为一至四十个字符',
  '颜色必须为六位十六进制色值', '浅色背景需较亮，深色背景需较暗',
];

function luminance(hex: string): number {
  const values = [1, 3, 5].map(offset => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
}

function contrast(first: string, second: string): number {
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

function expectAccessible(colors: PaletteColors, mode: ColorMode): void {
  const tokens = paletteTokens(colors, mode);
  expect(Object.keys(tokens).sort()).toEqual([...COLORS, ...Object.keys(UI_ALIASES)].sort());
  for (const [token, value] of Object.entries(tokens)) expect(value, token).toMatch(HEX);
  for (const surface of SURFACES) {
    for (const token of TEXT) {
      expect(contrast(tokens[token], tokens[surface]), `${mode}: ${token} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const token of EDGES) {
      expect(contrast(tokens[token], tokens[surface]), `${mode}: ${token} on ${surface}`).toBeGreaterThanOrEqual(3);
    }
  }
  expect(contrast(tokens['--on-accent'], tokens['--accent'])).toBeGreaterThanOrEqual(4.5);
  expect(contrast(tokens['--on-ink'], tokens['--ink'])).toBeGreaterThanOrEqual(4.5);
  for (const [alias, token] of Object.entries(UI_ALIASES)) expect(tokens[alias]).toBe(tokens[token]);
  expect(contrast(tokens['--ui-primary-foreground'], tokens['--ui-primary'])).toBeGreaterThanOrEqual(4.5);
}

function document(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    name: '自定义海洋',
    light: { background: '#f8fcff', accent: '#2563eb' },
    dark: { background: '#101c2d', accent: '#60a5fa' },
    ...overrides,
  });
}

describe('theme palette tokens', () => {
  it('exposes the frozen preset identities, limits and Dailybot seed colors', () => {
    expect(DEFAULT_PALETTE_ID).toBe('dailybot');
    expect(PALETTE_LIMITS).toEqual({ name: 40, importBytes: 16384, customCount: 20 });
    expect(BUILTIN_PALETTES.map(({ id, name }) => [id, name])).toEqual([
      ['dailybot', 'Dailybot'], ['ocean', '海洋'], ['grove', '森林'],
      ['ember', '余晖'], ['iris', '鸢尾'], ['rose', '玫瑰'],
    ]);
    expect(BUILTIN_PALETTES[0].light).toEqual({ background: '#ffffff', accent: '#36d6bf' });
    expect(BUILTIN_PALETTES[0].dark).toEqual({ background: '#15201e', accent: '#3fe0c8' });
    expect(new Set(BUILTIN_PALETTES.map(palette => palette.light.accent)).size).toBe(6);
  });

  for (const id of ['dailybot', 'ocean', 'grove', 'ember', 'iris', 'rose']) {
    for (const mode of MODES) {
      it(`${id} ${mode} meets text, status, control and focus contrast requirements`, () => {
        const palette = BUILTIN_PALETTES.find(candidate => candidate.id === id)!;
        expectAccessible(palette[mode], mode);
        const tokens = paletteTokens(palette[mode], mode);
        expect(tokens['--bg']).toBe(palette[mode].background);
        expect(tokens['--accent']).toBe(palette[mode].accent);
        expect(paletteTokens(palette[mode], mode)).toEqual(tokens);
      });
    }
  }

  it('keeps dark tooltip and overlay ink dark while its text remains readable', () => {
    for (const palette of BUILTIN_PALETTES) {
      const tokens = paletteTokens(palette.dark, 'dark');
      expect(luminance(tokens['--ink'])).toBeLessThanOrEqual(luminance(palette.dark.background));
      expect(contrast(tokens['--on-ink'], tokens['--ink'])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('outputs only the existing CSS color tokens, without shadows, geometry or font variables', () => {
    const css = readFileSync('web/src/styles.css', 'utf8').split('/* tokens:end')[0];
    const declared = new Set([...css.matchAll(/(--[\w-]+):/gu)].map(match => match[1]));
    for (const token of Object.keys(paletteTokens(BUILTIN_PALETTES[0].light, 'light'))) {
      expect(declared.has(token), token).toBe(true);
      expect(token).not.toMatch(/shadow|radius|font|space|width|duration|control|leading/u);
    }
  });

  it('adjusts very pale, dark and saturated accents without changing their seed', () => {
    for (const mode of MODES) {
      for (const background of mode === 'light' ? ['#ffffff', '#c4c4c4', '#ffff00'] : ['#000000', '#606060', '#0000ff']) {
        for (const accent of ['#ffffff', '#000000', '#808080', '#ff0000', '#00ff00', '#0000ff']) {
          const colors = { background, accent };
          expectAccessible(colors, mode);
          expect(paletteTokens(colors, mode)['--accent']).toBe(accent);
        }
      }
    }
  });

  it('rejects unsafe direct input and backgrounds that contradict their mode', () => {
    expect(() => paletteTokens({ background: '#fff', accent: '#123456' }, 'light')).toThrow('颜色必须为六位十六进制色值');
    expect(() => paletteTokens({ background: '#ffffff', accent: 'var(--private)' }, 'light')).toThrow(Error);
    expect(() => paletteTokens({ background: '#000000', accent: '#123456' }, 'light')).toThrow(Error);
    expect(() => paletteTokens({ background: '#ffffff', accent: '#123456' }, 'dark')).toThrow(Error);
  });
});

describe('theme palette import and export', () => {
  it('round trips all presets using the provided id and only the versioned public schema', () => {
    for (const palette of BUILTIN_PALETTES) {
      const json = exportPalette(palette);
      expect(JSON.parse(json)).toEqual({ version: 1, name: palette.name, light: palette.light, dark: palette.dark });
      expect(importPalette(json, 'custom-local')).toEqual({ ...palette, id: 'custom-local' });
    }
  });

  it('normalizes name and hex case while ignoring imported ids and unrelated private fields', () => {
    const palette = importPalette(document({
      name: '  我的主题  ',
      id: 'untrusted-id',
      private: 'discard-me',
      light: { background: '#FAFAFA', accent: '#ABCDEF', extra: 'discard-me' },
    }), 'custom-trusted');
    expect(palette).toEqual({
      id: 'custom-trusted', name: '我的主题',
      light: { background: '#fafafa', accent: '#abcdef' },
      dark: { background: '#101c2d', accent: '#60a5fa' },
    });
    const json = exportPalette(palette);
    expect(json).not.toContain('custom-trusted');
    expect(json).not.toContain('discard-me');
    for (const mode of MODES) expectAccessible(palette[mode], mode);
  });

  const invalidDocuments: [string, string][] = [
    ['malformed JSON', '{private-secret'],
    ['null', 'null'],
    ['array', '[]'],
    ['missing version', document({ version: undefined })],
    ['wrong version', document({ version: 2 })],
    ['string version', document({ version: '1' })],
    ['missing name', document({ name: undefined })],
    ['empty name', document({ name: '' })],
    ['blank name', document({ name: ' \n ' })],
    ['non-string name', document({ name: 42 })],
    ['long name', document({ name: '色'.repeat(41) })],
    ['long padded name', document({ name: ` ${'色'.repeat(40)}` })],
    ['missing light', document({ light: undefined })],
    ['missing dark', document({ dark: undefined })],
    ['array colors', document({ light: ['#ffffff', '#123456'] })],
    ['null colors', document({ dark: null })],
    ['missing background', document({ light: { accent: '#123456' } })],
    ['missing accent', document({ dark: { background: '#101c2d' } })],
    ['inverted light', document({ light: { background: '#101c2d', accent: '#123456' } })],
    ['inverted dark', document({ dark: { background: '#fafafa', accent: '#123456' } })],
    ['ambiguous light', document({ light: { background: '#808080', accent: '#123456' } })],
    ['ambiguous dark', document({ dark: { background: '#808080', accent: '#123456' } })],
  ];
  for (const color of ['#fff', '#ffffff00', 'red', 'transparent', 'var(--bg)', '#ffffff;--bg:red', 'url(secret)', 123456]) {
    invalidDocuments.push([`unsafe color ${color}`, document({ light: { background: '#ffffff', accent: color } })]);
  }
  for (const [label, json] of invalidDocuments) {
    it(`rejects ${label} with a fixed readable error that does not echo input`, () => {
      expect(() => importPalette(json, 'custom')).toThrow(Error);
      try {
        importPalette(json, 'custom');
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        if (!(error instanceof Error)) throw error;
        expect(IMPORT_ERRORS).toContain(error.message);
      }
    });
  }

  it('enforces the UTF-8 byte limit including whitespace and accepts an exact-limit document', () => {
    const json = document({ name: '色'.repeat(PALETTE_LIMITS.name) });
    const bytes = new TextEncoder().encode(json).length;
    const exact = json + ' '.repeat(PALETTE_LIMITS.importBytes - bytes);
    expect(importPalette(exact, 'custom').name).toBe('色'.repeat(PALETTE_LIMITS.name));
    expect(() => importPalette(`${exact} `, 'custom')).toThrow('主题文件过大');
    expect(() => importPalette(document({ extra: '色'.repeat(6000) }), 'custom')).toThrow('主题文件过大');
  });

  it('exports only public seed fields even if runtime objects contain unrelated data', () => {
    const palette: ThemePalette & { private: string } = {
      ...BUILTIN_PALETTES[0], private: 'secret',
      light: { ...BUILTIN_PALETTES[0].light, ...{ extra: 'secret' } },
    };
    expect(JSON.parse(exportPalette(palette))).toEqual({
      version: 1, name: palette.name, light: BUILTIN_PALETTES[0].light, dark: BUILTIN_PALETTES[0].dark,
    });
    expect(() => exportPalette({ ...palette, light: { background: '#ffffff', accent: 'red' } })).toThrow(Error);
  });
});

const defaultContrastPairs: [string, string, number][] = [
  ['text', 'bg', 4.5], ['text-2', 'bg', 4.5], ['text-3', 'bg', 4.5], ['text-3', 'surface-2', 4.5],
  ['accent-text', 'bg', 4.5], ['accent-text', 'accent-soft', 4.5], ['on-accent', 'accent', 4.5],
  ['on-ink', 'ink', 4.5], ['accent-strong', 'bg', 3], ['warn-text', 'warn-soft', 4.5],
  ['danger-text', 'danger-soft', 4.5],
];

describe('default CSS before a palette is applied', () => {
  const defaults = parseTokens(readFileSync(TOKENS_SOURCE, 'utf8'));
  for (const mode of MODES) {
    it.each(defaultContrastPairs)(`default ${mode} %s on %s meets %s:1 contrast`, (foreground, background, threshold) => {
      const color = (name: string) => defaults[mode].get(`--${name}`) ?? defaults.light.get(`--${name}`) ?? '';
      expect(contrast(color(foreground), color(background))).toBeGreaterThanOrEqual(threshold);
    });
  }
});
