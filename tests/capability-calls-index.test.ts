import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import { productMigrations } from '../src/storage/migrations.js';

// The daily web-search limit counts calls by name and time on every search; that count must not scan every call.
let dir: string;
let store: ProductStore | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test('按名称和时间统计工具调用走索引，不扫全表', () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-capability-index-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  const count = "SELECT COUNT(*) AS n FROM capability_calls WHERE name = 'web.search' AND created_at >= ? AND created_at < ?";
  const plan = store.db
    .prepare(`EXPLAIN QUERY PLAN ${count}`)
    .all('2026-10-21T16:00:00.000Z', '2026-10-22T16:00:00.000Z') as { detail: string }[];
  expect(plan.map(row => row.detail).join(' ')).toContain('idx_capability_calls_name_created');
});

test('旧库升级到 10 保留已有调用记录；回到上一版仍能打开', () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-capability-index-upgrade-'));
  const path = join(dir, 'product.sqlite');
  const legacy = new ProductStore(path, { steps: productMigrations.filter(step => step.to <= 9) });
  legacy.db.prepare('INSERT INTO capability_calls(id, run_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('c1', 'r1', 'web.search', 'succeeded', '2026-10-21T16:30:00.000Z');
  legacy.close();
  const upgraded = new ProductStore(path);
  try {
    expect(upgraded.schemaVersion()).toBe(productMigrations.at(-1)!.to);
    expect(upgraded.db.prepare('SELECT COUNT(*) AS n FROM capability_calls').get()).toEqual({ n: 1 });
  } finally {
    upgraded.close();
  }
  // The previous version sees a newer schema as up to date and works with the extra index.
  store = new ProductStore(path, { steps: productMigrations.filter(step => step.to <= 9) });
  expect(store.db.prepare('SELECT COUNT(*) AS n FROM capability_calls').get()).toEqual({ n: 1 });
});
