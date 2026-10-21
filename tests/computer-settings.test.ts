import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import { readComputerSettings, updateComputerSettings } from '../src/computer/settings.js';

const opened: { dir: string; store: ProductStore }[] = [];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'dailybot-computer-settings-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  opened.push({ dir, store });
  return store;
}

afterEach(() => {
  for (const { dir, store } of opened.splice(0)) {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('defaults to ask with a five minute timeout', () => {
  expect(readComputerSettings(setup())).toEqual({ execution: 'ask', commandTimeoutMinutes: 5 });
});

test('updates execution and keeps the timeout', () => {
  const store = setup();
  updateComputerSettings(store, { execution: 'always' });
  expect(readComputerSettings(store)).toEqual({ execution: 'always', commandTimeoutMinutes: 5 });
  updateComputerSettings(store, { commandTimeoutMinutes: 30 });
  expect(readComputerSettings(store)).toEqual({ execution: 'always', commandTimeoutMinutes: 30 });
});

test.each([
  { foo: 1 },
  { commandTimeoutMinutes: 0 },
  { commandTimeoutMinutes: 31 },
  { commandTimeoutMinutes: 2.5 },
  { execution: 'sometimes' },
  null,
  [],
])('rejects invalid settings %j', input => {
  const store = setup();
  expect(() => updateComputerSettings(store, input)).toThrow('电脑设置无效');
  expect(readComputerSettings(store)).toEqual({ execution: 'ask', commandTimeoutMinutes: 5 });
});

test('migration 7 creates command_runs', () => {
  const store = setup();
  const columns = (store.db.prepare('PRAGMA table_info(command_runs)').all() as { name: string }[]).map(c => c.name);
  expect(columns).toEqual(expect.arrayContaining(['status', 'expires_at', 'pid', 'output_truncated', 'flagged']));
  expect(store.schemaVersion()).toBeGreaterThanOrEqual(7);
});
