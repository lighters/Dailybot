export type ColorMode = 'light' | 'dark';
export type PaletteColors = { background: string; accent: string };
export type ThemePalette = { id: string; name: string; light: PaletteColors; dark: PaletteColors };

export const DEFAULT_PALETTE_ID = 'dailybot';
export const PALETTE_LIMITS = { name: 40, importBytes: 16384, customCount: 20 } as const;

export const BUILTIN_PALETTES: readonly ThemePalette[] = [
  {
    id: 'dailybot', name: 'Dailybot',
    light: { background: '#ffffff', accent: '#36d6bf' },
    dark: { background: '#15201e', accent: '#3fe0c8' },
  },
  {
    id: 'ocean', name: '海洋',
    light: { background: '#f8fbff', accent: '#3978dc' },
    dark: { background: '#141c29', accent: '#71a9ff' },
  },
  {
    id: 'grove', name: '森林',
    light: { background: '#f8fbf7', accent: '#40905c' },
    dark: { background: '#172019', accent: '#80c78f' },
  },
  {
    id: 'ember', name: '余晖',
    light: { background: '#fffaf5', accent: '#d87938' },
    dark: { background: '#251b16', accent: '#f5ac77' },
  },
  {
    id: 'iris', name: '鸢尾',
    light: { background: '#fbf9ff', accent: '#8560d5' },
    dark: { background: '#1d1929', accent: '#b59aef' },
  },
  {
    id: 'rose', name: '玫瑰',
    light: { background: '#fff8fa', accent: '#cb6285' },
    dark: { background: '#26191f', accent: '#ed93b1' },
  },
];

const HEX_COLOR = /^#[0-9a-f]{6}$/iu;
const BLACK = '#000000';
const WHITE = '#ffffff';
const TEXT_CONTRAST = 4.5;
const CONTROL_CONTRAST = 3;
const LIGHT_BACKGROUND_MIN = 0.55;
const DARK_BACKGROUND_MAX = 0.12;
const CONTRAST_STEPS = 100;
const FORMAT_ERROR = '主题文件格式不正确';
const COLOR_ERROR = '颜色必须为六位十六进制色值';
const MODE_ERROR = '浅色背景需较亮，深色背景需较暗';
const CONTRAST_ERROR = '主题颜色无法满足可读性要求，请调整背景色或强调色';

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(FORMAT_ERROR);
  return value as Record<string, unknown>;
}

function readColors(value: unknown, mode: ColorMode): PaletteColors {
  const colors = record(value);
  if (typeof colors.background !== 'string' || !HEX_COLOR.test(colors.background)
    || typeof colors.accent !== 'string' || !HEX_COLOR.test(colors.accent)) {
    throw new Error(COLOR_ERROR);
  }
  const background = colors.background.toLowerCase();
  const brightness = luminance(background);
  if ((mode === 'light' && brightness < LIGHT_BACKGROUND_MIN) || (mode === 'dark' && brightness > DARK_BACKGROUND_MAX)) {
    throw new Error(MODE_ERROR);
  }
  return { background, accent: colors.accent.toLowerCase() };
}

function luminance(color: string): number {
  const linear = [1, 3, 5].map(offset => {
    const channel = Number.parseInt(color.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

function contrast(first: string, second: string): number {
  const firstLight = luminance(first);
  const secondLight = luminance(second);
  return (Math.max(firstLight, secondLight) + 0.05) / (Math.min(firstLight, secondLight) + 0.05);
}

function mix(first: string, second: string, amount: number): string {
  const channels = [1, 3, 5].map(offset => {
    const from = Number.parseInt(first.slice(offset, offset + 2), 16);
    const to = Number.parseInt(second.slice(offset, offset + 2), 16);
    return Math.round(from + (to - from) * amount).toString(16).padStart(2, '0');
  });
  return `#${channels.join('')}`;
}

function readable(seed: string, toward: string, backgrounds: string[], minimum: number): string {
  // Check rounded output colors, so quantization cannot turn an accepted contrast into a failing CSS value.
  for (let step = 0; step <= CONTRAST_STEPS; step += 1) {
    const candidate = mix(seed, toward, step / CONTRAST_STEPS);
    if (backgrounds.every(background => contrast(candidate, background) >= minimum)) return candidate;
  }
  throw new Error(CONTRAST_ERROR);
}

function onColor(background: string): string {
  const foreground = contrast(BLACK, background) >= contrast(WHITE, background) ? BLACK : WHITE;
  if (contrast(foreground, background) < TEXT_CONTRAST) throw new Error(CONTRAST_ERROR);
  return foreground;
}

export function paletteTokens(colors: PaletteColors, mode: ColorMode): Record<string, string> {
  if (mode !== 'light' && mode !== 'dark') throw new Error(FORMAT_ERROR);
  const { background, accent } = readColors(colors, mode);
  const foreground = mode === 'light' ? BLACK : WHITE;
  const tinted = mix(background, accent, 0.025);
  const surface = mix(tinted, foreground, 0.02);
  const surface2 = mix(tinted, foreground, 0.04);
  const surface3 = mix(tinted, foreground, 0.06);
  const accentSoft = mix(background, accent, 0.08);
  const warnSeed = '#ffb020';
  const dangerSeed = '#ff5a4e';
  const warnSoft = mix(background, warnSeed, 0.08);
  const dangerSoft = mix(background, dangerSeed, 0.08);
  const backgrounds = [background, tinted, surface, surface2, surface3, accentSoft, warnSoft, dangerSoft];
  const text = readable(mix(tinted, foreground, 0.88), foreground, backgrounds, TEXT_CONTRAST);
  const text2 = readable(mix(tinted, foreground, 0.72), foreground, backgrounds, TEXT_CONTRAST);
  const text3 = readable(mix(tinted, foreground, 0.56), foreground, backgrounds, TEXT_CONTRAST);
  const line = readable(mix(tinted, foreground, 0.3), foreground, backgrounds, CONTROL_CONTRAST);
  const lineStrong = readable(mix(tinted, foreground, 0.45), foreground, backgrounds, CONTROL_CONTRAST);
  const accentStrong = readable(accent, foreground, backgrounds, CONTROL_CONTRAST);
  const accentText = readable(accent, foreground, backgrounds, TEXT_CONTRAST);
  const warn = readable(warnSeed, foreground, backgrounds, CONTROL_CONTRAST);
  const warnText = readable(warnSeed, foreground, backgrounds, TEXT_CONTRAST);
  const danger = readable(dangerSeed, foreground, backgrounds, CONTROL_CONTRAST);
  const dangerText = readable(dangerSeed, foreground, backgrounds, TEXT_CONTRAST);
  const ink = mode === 'light' ? text : mix(background, BLACK, 0.18);

  return {
    '--bg': background,
    '--surface': surface,
    '--surface-2': surface2,
    '--surface-3': surface3,
    '--fill-muted': lineStrong,
    '--line': line,
    '--line-strong': lineStrong,
    '--text': text,
    '--text-2': text2,
    '--text-3': text3,
    '--ink': ink,
    '--on-ink': onColor(ink),
    '--on-accent': onColor(accent),
    '--accent': accent,
    '--accent-strong': accentStrong,
    '--accent-text': accentText,
    '--accent-soft': accentSoft,
    '--accent-line': accentStrong,
    '--warn': warn,
    '--warn-text': warnText,
    '--warn-soft': warnSoft,
    '--warn-line': warn,
    '--danger': danger,
    '--danger-text': dangerText,
    '--danger-soft': dangerSoft,
    '--danger-line': danger,
    '--text-secondary': text2,
    '--text-tertiary': text3,
    '--muted': text3,
    '--conversation-bg': tinted,
    '--conversation-paper': background,
    '--conversation-rail': surface,
    '--conversation-bubble': surface2,
    '--conversation-hover': surface3,
    '--conversation-line': line,
    '--conversation-text': text,
    '--conversation-muted': text3,
    '--conversation-accent': accentText,
    '--ui-background': background,
    '--ui-foreground': text,
    '--ui-muted': surface,
    '--ui-muted-foreground': text3,
    '--ui-border': line,
    '--ui-input': text3,
    '--ui-primary': accentText,
    '--ui-primary-foreground': background,
    '--ui-destructive': dangerText,
    '--ui-ring': accentText,
    '--ui-ring-border': accentText,
  };
}

function readPalette(value: unknown, id: string): ThemePalette {
  const palette = record(value);
  if (palette.version !== 1) throw new Error('不支持的主题版本');
  if (typeof palette.name !== 'string' || !palette.name.trim() || palette.name.length > PALETTE_LIMITS.name) {
    throw new Error('主题名称需为一至四十个字符');
  }
  const light = readColors(palette.light, 'light');
  const dark = readColors(palette.dark, 'dark');
  // Import and export accept only seeds that the renderer can turn into accessible tokens.
  paletteTokens(light, 'light');
  paletteTokens(dark, 'dark');
  return { id, name: palette.name.trim(), light, dark };
}

export function importPalette(json: string, id: string): ThemePalette {
  if (typeof json !== 'string') throw new Error(FORMAT_ERROR);
  if (json.length > PALETTE_LIMITS.importBytes || new TextEncoder().encode(json).length > PALETTE_LIMITS.importBytes) {
    throw new Error('主题文件过大');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error(FORMAT_ERROR);
  }
  return readPalette(parsed, id);
}

export function exportPalette(palette: ThemePalette): string {
  const validated = readPalette({ version: 1, name: palette.name, light: palette.light, dark: palette.dark }, palette.id);
  return JSON.stringify({ version: 1, name: validated.name, light: validated.light, dark: validated.dark }, null, 2);
}
