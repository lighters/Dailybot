// Preserve the earlier approved prototypes as standalone reference pages, generated from their frozen original sources.
import { readFile, writeFile } from 'node:fs/promises';
const source = new URL('../assets/2026-11-05-workspace-next-baseline/settings-sources.json', import.meta.url);
const sources = JSON.parse(await readFile(source, 'utf8'));
for (const name of ['alma-settings', 'alma-settings-refined']) {
  let html = sources[`${name}.html`];
  html = html.replace(/<link rel="stylesheet" href="([^"]+)">/gu, (_, file) => `<style>${sources[file]}</style>`);
  html = html.replace(/<script src="[^"]+" defer><\/script>/gu, '');
  const script = sources[`${name}.js`].replace(/<\/script/giu, '<\\/script');
  html = html.replace('</body>', () => `<script>${script}</script></body>`);
  await writeFile(new URL(`${name}.html`, import.meta.url), html.replace(/[ \t]+$/gmu, ''));
}
