import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from '../web/src/App';

// The page has no DOM here; App only reads the shell flag that main.tsx sets on the root element.
function renderApp(shell: string | undefined): string {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('location', { hash: '', search: '' });
  vi.stubGlobal('document', { documentElement: { dataset: shell ? { shell } : {} } });
  return renderToStaticMarkup(createElement(App));
}
const strips = (html: string) => html.match(/<div class="titlebar-drag"[^>]*>.*?<\/div>/gu) ?? [];

afterEach(() => vi.unstubAllGlobals());

describe('desktop drag strip', () => {
  it('renders exactly one empty, hidden strip in the desktop client', () => {
    const found = strips(renderApp('desktop'));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain('aria-hidden="true"');
    expect(found[0]).toMatch(/><\/div>$/u);
  });

  it('renders no strip in a browser', () => {
    expect(renderApp(undefined)).not.toContain('titlebar-drag');
  });
});
