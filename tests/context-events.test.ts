import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';

let dir: string;
let store: ProductStore | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
  rmSync(dir, { recursive: true, force: true });
});

// Another device's attachment changes reach this client only through events (the connected poll skips context).
test('添加或丢弃本次附件会发出 library.updated 事件', () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-attachment-events-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  const events = () => store!.db.prepare("SELECT type, bot_id FROM events WHERE type = 'library.updated'").all();
  store.put('bot-attachment', 'a1', { id: 'a1', botId: 'b1', fileName: 'x.md', content: 'x' });
  expect(events()).toEqual([{ type: 'library.updated', bot_id: 'b1' }]);
  store.remove('bot-attachment', 'a1');
  expect(events()).toHaveLength(2);
});
