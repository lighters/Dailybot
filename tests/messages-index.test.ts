import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';
import { productMigrations } from '../src/storage/migrations.js';

// Opening a chat, its newest page and searching it all read one assistant's messages by seq; with several
// assistants that must not walk every assistant's messages.
let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const plan = (store: ProductStore, sql: string, ...params: (string | number)[]) =>
  (store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map(row => row.detail).join(' ');

test('一个助手的聊天、最新一页和聊天检索按助手读消息，走索引', () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-messages-index-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  try {
    expect(plan(store, 'SELECT * FROM messages WHERE bot_id=? ORDER BY seq', 'b')).toContain('idx_messages_bot_seq');
    expect(plan(store, 'SELECT * FROM messages WHERE bot_id=? ORDER BY seq DESC LIMIT ?', 'b', 20)).toContain('idx_messages_bot_seq');
    expect(plan(store, 'SELECT COUNT(*) FROM messages WHERE bot_id = ? AND seq < ?', 'b', 9)).toContain('idx_messages_bot_seq');
  } finally {
    store.close();
  }
});

test('旧库升级到 11 保留已有消息；回到上一版仍能打开', () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-messages-index-upgrade-'));
  const path = join(dir, 'product.sqlite');
  const legacy = new ProductStore(path, { steps: productMigrations.filter(step => step.to <= 10) });
  legacy.message('b', 'user', '合成消息');
  legacy.close();
  const upgraded = new ProductStore(path);
  try {
    expect(upgraded.schemaVersion()).toBe(productMigrations.at(-1)!.to);
    expect(upgraded.chat('b').map(m => m.content)).toEqual(['合成消息']);
  } finally {
    upgraded.close();
  }
  // The version before this one knows migrations up to 10 only and opens a v11 file as it is.
  const previous = new ProductStore(path, { steps: productMigrations.filter(step => step.to <= 10) });
  try {
    expect(previous.chat('b')).toHaveLength(1);
  } finally {
    previous.close();
  }
});
