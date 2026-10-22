import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DESKTOP_TOKENS, TOKENS_SOURCE, desktopTokens, parseTokens, tokenSection } from '../scripts/sync-tokens.js';

// Design tokens live once, at the top of web/src/styles.css; the Mac client's pages and the design system
// (docs/design/design-system) carry copies that must not drift (AGENTS.md「界面改动」, Design.md「参考与目标」).
const css = readFileSync(TOKENS_SOURCE, 'utf8');
const tokens = parseTokens(css);
const WEB_STYLESHEETS = ['web/src/styles.css', 'web/src/details.css', 'web/src/pairing.css'];
const DESKTOP_PAGES = ['desktop/electron/ui/index.html', 'desktop/electron/ui/settings.html', 'desktop/electron/ui/update.html'];
const DESIGN_SYSTEM_TOKENS = 'docs/design/design-system/project/tokens.json';
// Declared under :root[data-shell="desktop"] for the Mac client's title bar; a layout fact, not a design token.
const LOCAL_PROPERTIES = new Set(['--titlebar']);
const PROPERTY = /(--[a-z0-9-]+)\s*:/gu;
const USE = /var\((--[a-z0-9-]+)/gu;

interface TokenEntry { name: string; value: string | Record<string, string> }
interface TokenFamily { tokens: TokenEntry[] }
interface TypeStyle { name: string; fontSize: string; lineHeight?: string | number }
interface DesignSystemTokens {
  color: TokenFamily;
  spacing: TokenFamily;
  radius: TokenFamily;
  shadow: TokenFamily;
  timing: TokenFamily;
  control: TokenFamily;
  layout: TokenFamily;
  type: { groups: { styles: TypeStyle[] }[] };
}

/** `var(--text-2)` in the stylesheet is the alias `{text-2}` in tokens.json. */
function asSystemValue(value: string): string {
  return value.replace(/^var\((--[a-z0-9-]+)\)$/u, (_, name: string) => `{${name.slice(2)}}`);
}

function themed(entry: TokenEntry, theme: 'light' | 'dark'): string {
  return typeof entry.value === 'string' ? entry.value : entry.value[theme] ?? entry.value.light!;
}

describe('design tokens are declared once, at the top of styles.css', () => {
  it('declares the same dark values for the system theme and the pinned theme', () => {
    expect([...tokens.systemDark]).toEqual([...tokens.dark]);
  });

  it('gives every dark token a light value', () => {
    for (const name of tokens.dark.keys()) expect(tokens.light.has(name), name).toBe(true);
  });

  it('is the only place the web stylesheets declare custom properties', () => {
    for (const path of WEB_STYLESHEETS) {
      const content = readFileSync(path, 'utf8');
      const rest = path === TOKENS_SOURCE ? content.slice(tokenSection(css).length) : content;
      const declared = [...rest.matchAll(PROPERTY)].map(match => match[1]!).filter(name => !LOCAL_PROPERTIES.has(name));
      expect(declared, path).toEqual([]);
    }
  });

  it('defines every custom property the web stylesheets use', () => {
    for (const path of WEB_STYLESHEETS) {
      const used = new Set([...readFileSync(path, 'utf8').matchAll(USE)].map(match => match[1]!));
      for (const name of used) {
        if (!LOCAL_PROPERTIES.has(name)) expect(tokens.light.has(name), `${path} 用到的 ${name}`).toBe(true);
      }
    }
  });
});

describe('the Mac client pages take the same tokens', () => {
  it('ship a tokens.css generated from styles.css (run pnpm tokens after changing the block)', () => {
    expect(readFileSync(DESKTOP_TOKENS, 'utf8')).toBe(desktopTokens(css));
  });

  it('link tokens.css and declare no colors, custom properties or color scheme of their own', () => {
    for (const path of DESKTOP_PAGES) {
      const html = readFileSync(path, 'utf8');
      expect(html, path).toContain('<link rel="stylesheet" href="tokens.css" />');
      expect(html, path).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
      expect(html, path).not.toMatch(PROPERTY);
      expect(html, path).not.toContain('color-scheme');
      for (const name of new Set([...html.matchAll(USE)].map(match => match[1]!))) {
        expect(tokens.light.has(name), `${path} 用到的 ${name}`).toBe(true);
      }
    }
  });
});

describe('the design system mirrors the stylesheet', () => {
  const system = JSON.parse(readFileSync(DESIGN_SYSTEM_TOKENS, 'utf8')) as DesignSystemTokens;
  const families: (keyof Omit<DesignSystemTokens, 'type' | 'color'>)[] = [
    'spacing', 'radius', 'shadow', 'timing', 'control', 'layout',
  ];

  it('lists every color token with the stylesheet values in both themes', () => {
    const listed = new Map<string, TokenEntry>(system.color.tokens.map(entry => [`--${entry.name}`, entry]));
    for (const name of tokens.dark.keys()) expect(listed.has(name), `${name} 不在 tokens.json 的 color 里`).toBe(true);
    for (const [name, entry] of listed) {
      expect(asSystemValue(tokens.light.get(name) ?? ''), `${name} 浅色`).toBe(themed(entry, 'light'));
      expect(asSystemValue(tokens.dark.get(name) ?? tokens.light.get(name) ?? ''), `${name} 深色`).toBe(themed(entry, 'dark'));
    }
  });

  it('lists spacing, radius, shadow, timing, control and layout tokens with the stylesheet values', () => {
    const prefixes = ['--space-', '--radius-', '--shadow-', '--duration-', '--ease-', '--control-', '--rail', '--chat-width'];
    const listed = new Map<string, TokenEntry>(
      families.flatMap(family => system[family].tokens.map(entry => [`--${entry.name}`, entry] as const)),
    );
    for (const name of tokens.light.keys()) {
      if (prefixes.some(prefix => name.startsWith(prefix))) expect(listed.has(name), `${name} 不在 tokens.json 里`).toBe(true);
    }
    for (const [name, entry] of listed) expect(tokens.light.get(name), name).toBe(themed(entry, 'light'));
  });

  it('pairs each type style with a --font size and a --leading line height from the stylesheet', () => {
    const styles = system.type.groups.flatMap(group => group.styles);
    const leadings = [...tokens.light].filter(([name]) => name.startsWith('--leading-')).map(([, value]) => Number(value));
    const sizes = [...tokens.light.keys()].filter(name => name.startsWith('--font-'));
    expect(styles.map(style => `--font-${style.name}`).sort()).toEqual(sizes.sort());
    for (const style of styles) {
      expect(style.fontSize, style.name).toBe(tokens.light.get(`--font-${style.name}`));
      expect(leadings, `${style.name} 的行高`).toContain(Number(style.lineHeight));
    }
  });
});
