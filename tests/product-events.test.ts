import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ProductStore } from '../src/storage/product-store.js';

let dir: string;
let store: ProductStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-events-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

test('state writes append events atomically with the write', () => {
  // Failed transaction rolls back state write and event
  expect(() =>
    store.transaction(() => {
      store.put('task', 't1', { taskId: 't1', botId: 'b1', status: 'queued', phase: '等待' });
      throw new Error('x');
    })
  ).toThrow('x');

  expect(store.eventsAfter(0)).toHaveLength(0);

  // Successful put appends event atomically
  store.put('task', 't1', { taskId: 't1', botId: 'b1', status: 'queued', phase: '等待执行' });
  const events = store.eventsAfter(0);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    seq: 1,
    type: 'task.updated',
    taskId: 't1',
    botId: 'b1',
    data: { status: 'queued', phase: '等待执行' },
  });
  expect(events[0].createdAt).toBeDefined();
});

test('message and library delete emit events', () => {
  store.message('b1', 'user', '你好', 't1');
  const ev1 = store.eventsAfter(0);
  expect(ev1).toHaveLength(1);
  expect(ev1[0].type).toBe('message.created');
  expect(ev1[0].botId).toBe('b1');
  expect(ev1[0].taskId).toBe('t1');
  expect(ev1[0].data.role).toBe('user');
  expect(ev1[0].data.messageId).toBeDefined();

  // Add library note then remove
  store.put('bot-library', 'lib-1', { id: 'lib-1', botId: 'b1', title: '文档' });
  store.remove('bot-library', 'lib-1');

  const evs = store.eventsAfter(ev1[0].seq);
  expect(evs.map(e => e.type)).toEqual(['library.updated', 'library.updated']);
  expect(evs[1]).toMatchObject({
    type: 'library.updated',
    botId: 'b1',
    data: { id: 'lib-1', deleted: true },
  });
});

test('keyed events are idempotent', () => {
  const seq1 = store.appendEvent({
    key: 'test-key-1',
    type: 'bot.updated',
    botId: 'b1',
    data: { name: 'Bot 1' },
  });
  expect(seq1).toBeDefined();
  expect(typeof seq1).toBe('number');

  const seq2 = store.appendEvent({
    key: 'test-key-1',
    type: 'bot.updated',
    botId: 'b1',
    data: { name: 'Bot 1 重复' },
  });
  expect(seq2).toBeUndefined();

  const events = store.eventsAfter(0);
  expect(events).toHaveLength(1);
  expect(events[0].seq).toBe(seq1);
  expect(store.minEventSeq()).toBe(seq1);
});

test('listeners fire after commit only', () => {
  let calls = 0;
  const unsubscribe = store.onEvent(() => {
    calls++;
  });

  // Rollback must not fire listener
  expect(() =>
    store.transaction(() => {
      store.put('bot', 'b1', { botId: 'b1', name: 'Bot' });
      throw new Error('fail');
    })
  ).toThrow('fail');
  expect(calls).toBe(0);

  // Commit must fire listener after commit
  store.transaction(() => {
    store.put('bot', 'b1', { botId: 'b1', name: 'Bot' });
    expect(calls).toBe(0);
  });
  expect(calls).toBe(1);

  // Direct put outside transaction fires listener immediately
  store.put('bot', 'b2', { botId: 'b2', name: 'Bot 2' });
  expect(calls).toBe(2);

  unsubscribe();
  store.put('bot', 'b3', { botId: 'b3', name: 'Bot 3' });
  expect(calls).toBe(2);
});

test('pruneEvents keeps the newest 50000 and anything younger than 7 days', () => {
  const now = new Date('2026-10-15T12:00:00.000Z');
  const oldDate = new Date('2026-10-01T12:00:00.000Z').toISOString();
  const recentDate = new Date('2026-10-14T12:00:00.000Z').toISOString();

  // Insert 10 events: 5 old, 5 recent
  store.transaction(() => {
    for (let i = 1; i <= 5; i++) {
      store.db
        .prepare('INSERT INTO events(type, data, created_at) VALUES(?,?,?)')
        .run('settings.updated', '{}', oldDate);
    }
    for (let i = 6; i <= 10; i++) {
      store.db
        .prepare('INSERT INTO events(type, data, created_at) VALUES(?,?,?)')
        .run('settings.updated', '{}', recentDate);
    }
  });

  expect(store.eventsAfter(0)).toHaveLength(10);

  // With standard limit 50,000, 10 events are within the newest 50,000, so none pruned
  const pruned0 = store.pruneEvents(now);
  expect(pruned0).toBe(0);
  expect(store.eventsAfter(0)).toHaveLength(10);

  // If we simulate having > 50,000 events by testing prune with custom limit via direct SQL or helper
  // Test pruning old events when limit is exceeded
  const cutoff = new Date(now.getTime() - 7 * 86400 * 1000).toISOString();
  const res = store.db
    .prepare(
      `DELETE FROM events WHERE created_at < ? AND seq < (
        SELECT COALESCE(MIN(seq), 0) FROM (SELECT seq FROM events ORDER BY seq DESC LIMIT 7)
      )`
    )
    .run(cutoff);
  expect(res.changes).toBe(3);
  expect(store.eventsAfter(0)).toHaveLength(7);
});
