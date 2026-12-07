import { readFileSync } from 'node:fs';
import { test, expect } from 'vitest';

test('the distributed workbench prototype contains the complete license of the bundled ui-sdk', () => {
  const root = new URL('../', import.meta.url);
  const page = readFileSync(new URL('docs/design/directions/workbench-next.html', root), 'utf8');
  const license = readFileSync(new URL('node_modules/@ui-sdk/core/LICENSE', root), 'utf8').trim();
  expect(license.length).toBeGreaterThan(0);
  expect(page.includes(license)).toBe(true);
});
