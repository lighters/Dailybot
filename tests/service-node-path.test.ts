import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { stableNodePath } from '../src/service/paths.js';

let prefix: string;

beforeEach(() => {
  prefix = mkdtempSync(join(tmpdir(), 'dailybot-node-path-'));
});

afterEach(() => {
  rmSync(prefix, { recursive: true, force: true });
});

function makeNode(path: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '');
  return path;
}

function stable(execPath: string): string {
  return stableNodePath(execPath, realpathSync, existsSync);
}

test('a Cellar node resolves to the stable bin/node symlink', () => {
  const real = makeNode(join(prefix, 'Cellar', 'node', '24.19.0', 'bin', 'node'));
  mkdirSync(join(prefix, 'bin'), { recursive: true });
  symlinkSync(real, join(prefix, 'bin', 'node'));
  expect(stable(real)).toBe(join(prefix, 'bin', 'node'));
});

test('opt/node@24 is chosen when bin/node points at another node', () => {
  const real = makeNode(join(prefix, 'Cellar', 'node@24', '24.19.0', 'bin', 'node'));
  const other = makeNode(join(prefix, 'Cellar', 'node', '26.1.0', 'bin', 'node'));
  mkdirSync(join(prefix, 'bin'), { recursive: true });
  symlinkSync(other, join(prefix, 'bin', 'node'));
  mkdirSync(join(prefix, 'opt'), { recursive: true });
  symlinkSync(join(prefix, 'Cellar', 'node@24', '24.19.0'), join(prefix, 'opt', 'node@24'));
  expect(stable(real)).toBe(join(prefix, 'opt', 'node@24', 'bin', 'node'));
});

test('a Cellar node without a matching stable path is kept', () => {
  const real = makeNode(join(prefix, 'Cellar', 'node', '24.19.0', 'bin', 'node'));
  expect(stable(real)).toBe(real);
});

test('a non-Homebrew node path is unchanged', () => {
  const real = makeNode(join(prefix, 'nvm', 'v24', 'bin', 'node'));
  expect(stable(real)).toBe(real);
});
