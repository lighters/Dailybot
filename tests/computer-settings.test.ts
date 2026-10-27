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

const DEFAULTS = { execution: 'ask', commandTimeoutMinutes: 5, unattendedApprovalMinutes: 1_440 };

test('defaults to ask, a five minute timeout and a 24 hour unattended confirmation limit', () => {
  expect(readComputerSettings(setup())).toEqual(DEFAULTS);
});

test('updates execution and keeps the timeout', () => {
  const store = setup();
  updateComputerSettings(store, { execution: 'always' });
  expect(readComputerSettings(store)).toEqual({ ...DEFAULTS, execution: 'always' });
  updateComputerSettings(store, { commandTimeoutMinutes: 30 });
  expect(readComputerSettings(store)).toEqual({ ...DEFAULTS, execution: 'always', commandTimeoutMinutes: 30 });
});

test('a settings row saved before the unattended limit existed reads the 24 hour default', () => {
  const store = setup();
  store.put('settings', 'computer', { execution: 'always', commandTimeoutMinutes: 7 });
  expect(readComputerSettings(store)).toEqual({ execution: 'always', commandTimeoutMinutes: 7, unattendedApprovalMinutes: 1_440 });
});

test.each([10, 90, 10_080])('accepts an unattended confirmation limit of %i minutes', minutes => {
  const store = setup();
  updateComputerSettings(store, { unattendedApprovalMinutes: minutes });
  expect(readComputerSettings(store)).toEqual({ ...DEFAULTS, unattendedApprovalMinutes: minutes });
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
  expect(readComputerSettings(store)).toEqual(DEFAULTS);
});

test.each([9, 10_081, 30.5, '60', null])('rejects an unattended confirmation limit of %j', minutes => {
  const store = setup();
  expect(() => updateComputerSettings(store, { unattendedApprovalMinutes: minutes })).toThrow(
    '无人在场时的确认时限应在 10 分钟到 7 天之间'
  );
  expect(readComputerSettings(store)).toEqual(DEFAULTS);
});

test('migration 7 creates command_runs', () => {
  const store = setup();
  const columns = (store.db.prepare('PRAGMA table_info(command_runs)').all() as { name: string }[]).map(c => c.name);
  expect(columns).toEqual(expect.arrayContaining(['status', 'expires_at', 'pid', 'output_truncated', 'flagged']));
  expect(store.schemaVersion()).toBeGreaterThanOrEqual(7);
});
