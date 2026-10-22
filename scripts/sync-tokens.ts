import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Design tokens are declared once, at the top of web/src/styles.css. The Mac client's local pages (desktop/electron/ui) are
 * static files the shell loads from their own directory, so they cannot import that stylesheet: `pnpm tokens` copies the
 * token section into desktop/electron/ui/tokens.css, and tests/design-tokens.test.ts fails when the copy is stale.
 */
export const TOKENS_SOURCE = 'web/src/styles.css';
export const DESKTOP_TOKENS = 'desktop/electron/ui/tokens.css';
export const END_MARKER = '/* tokens:end';
const DARK_SELECTOR = ':root[data-theme="dark"]{';
const SYSTEM_DARK_SELECTOR = ':root:not([data-theme="light"]){';
const GENERATED_HEADER = '/* Generated from web/src/styles.css by `pnpm tokens`. Edit the tokens there, never here. */\n';
const DECLARATION = /^\s*(--[a-z0-9-]+):([^;]+);/gmu;

/** The token section of the stylesheet: everything before the end marker. */
export function tokenSection(css: string): string {
  const end = css.indexOf(END_MARKER);
  if (end < 0) throw new Error(`${TOKENS_SOURCE} 缺少 ${END_MARKER} 标记`);
  return css.slice(0, end);
}

export function desktopTokens(css: string): string {
  return GENERATED_HEADER + tokenSection(css);
}

/** Custom properties declared in the block that opens with `selector`, in source order. */
export function declarations(css: string, selector: string): Map<string, string> {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`${TOKENS_SOURCE} 缺少 ${selector}`);
  const body = css.slice(start + selector.length, css.indexOf('\n}', start));
  const found = new Map<string, string>();
  for (const match of body.matchAll(DECLARATION)) found.set(match[1]!, match[2]!.trim());
  return found;
}

export interface TokenValues { light: Map<string, string>; dark: Map<string, string>; systemDark: Map<string, string> }

/** Light values from the first :root block, dark from the pinned-dark block and from the system-dark block. */
export function parseTokens(css: string): TokenValues {
  const section = tokenSection(css);
  return {
    light: declarations(section, ':root{'),
    dark: declarations(section, DARK_SELECTOR),
    systemDark: declarations(section, SYSTEM_DARK_SELECTOR),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(DESKTOP_TOKENS, desktopTokens(readFileSync(TOKENS_SOURCE, 'utf8')));
  console.log(`已写入 ${DESKTOP_TOKENS}`);
}
