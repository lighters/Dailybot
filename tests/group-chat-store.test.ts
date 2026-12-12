import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { ProductStore } from '../src/storage/product-store.js';
import { productMigrations } from '../src/storage/migrations.js';
import { GROUP_KIND, GROUP_REVISION_KIND, type GroupChat, type GroupChatRevision } from '../src/contracts/group-chat.js';

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const BEFORE_GROUPS = productMigrations.filter(step => step.to <= 11);
const WITH_GROUPS = productMigrations.filter(step => step.to <= 12);
const plan = (store: ProductStore, sql: string, ...params: string[]) =>
  (store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map(row => row.detail).join(' ');
const columns = (store: ProductStore) =>
  (store.db.prepare('PRAGMA table_xinfo(records)').all() as { name: string }[]).map(column => column.name);

function group(revision = 1): GroupChat {
  return {
    groupId: 'g1', ownerId: 'o', name: '发布准备群', hostBotId: 'main', memberBotIds: ['a', 'b'], status: 'active',
    revision, createdAt: '2026-10-22T00:00:00.000Z', updatedAt: `2026-10-22T00:0${revision}:00.000Z`,
  };
}

test('旧库升级到 12：先写备份，保留旧记录，任务能按群读取并走索引', () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-group-store-'));
  const path = join(dir, 'product.sqlite');
  const legacy = new ProductStore(path, { steps: BEFORE_GROUPS });
  legacy.put('task', 't-old', { taskId: 't-old', botId: 'main', status: 'succeeded' });
  legacy.close();
  const store = new ProductStore(path, { steps: WITH_GROUPS });
  try {
    expect(store.schemaVersion()).toBe(12);
    expect(readdirSync(join(dir, 'backups')).some(name => name.startsWith('product-v11-'))).toBe(true);
    store.put('task', 't-group', { taskId: 't-group', botId: 'main', status: 'queued', groupId: 'g1' });
    store.put('task', 't-other', { taskId: 't-other', botId: 'main', status: 'queued', groupId: 'g2' });
    expect(store.listWhere<{ taskId: string }>('task', { groupId: 'g1' }).map(task => task.taskId)).toEqual(['t-group']);
    expect(store.listWhere<{ taskId: string }>('task', { botId: 'main' })).toHaveLength(3);
    expect(plan(store, 'SELECT data FROM records WHERE kind = ? AND group_id = ?', 'task', 'g1')).toContain('records_kind_group');
    // A group's own messages, newest few, without their members' subtasks: read by the query, not filtered after.
    store.put('task', 't-member', { taskId: 't-member', botId: 'm', status: 'queued', groupId: 'g1', parentTaskId: 't-group' });
    store.put('task', 't-group-2', { taskId: 't-group-2', botId: 'main', status: 'queued', groupId: 'g1' });
    const top = store.listWhere<{ taskId: string }>('task', { groupId: 'g1', topLevel: true, order: 'desc', limit: 1 });
    expect(top.map(task => task.taskId)).toEqual(['t-group-2']);
    expect(store.listWhere('task', { groupId: 'g1', topLevel: true })).toHaveLength(2);
    expect([...store.idsWithGroup('task', ['t-old', 't-group', 't-member', 'nope'])].sort()).toEqual(['t-group', 't-member']);
  } finally {
    store.close();
  }
});

test('上一版打开 12 版的库照常运行，群记录留在库里', () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-group-store-rollback-'));
  const path = join(dir, 'product.sqlite');
  const store = new ProductStore(path, { steps: WITH_GROUPS });
  store.put(GROUP_KIND, 'g1', group());
  store.message('group:g1', 'user', '合成群消息');
  store.close();
  const previous = new ProductStore(path, { steps: BEFORE_GROUPS });
  try {
    expect(previous.schemaVersion()).toBe(12);
    expect(previous.get<GroupChat>(GROUP_KIND, 'g1')?.name).toBe('发布准备群');
    expect(previous.chat('main')).toEqual([]);
  } finally {
    previous.close();
  }
});

test('12 版迁移中途失败整体回滚：版本仍是 11，没有群列', () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-group-store-fail-'));
  const path = join(dir, 'product.sqlite');
  const legacy = new ProductStore(path, { steps: BEFORE_GROUPS });
  legacy.put('bot', 'main', { botId: 'main' });
  legacy.close();
  const last = WITH_GROUPS.at(-1)!;
  const failing = [...BEFORE_GROUPS, {
    to: last.to,
    up(db: DatabaseSync) {
      last.up(db);
      throw new Error('合成失败');
    },
  }];
  expect(() => new ProductStore(path, { steps: failing })).toThrow('合成失败');
  const reopened = new ProductStore(path, { steps: BEFORE_GROUPS });
  try {
    expect(reopened.schemaVersion()).toBe(11);
    expect(columns(reopened)).not.toContain('group_id');
    expect(reopened.get<{ botId: string }>('bot', 'main')?.botId).toBe('main');
  } finally {
    reopened.close();
  }
  expect(existsSync(join(dir, 'backups'))).toBe(true);
});

test('每次保存群都留一份当时的名字与成员', () => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-group-store-rev-'));
  const store = new ProductStore(join(dir, 'product.sqlite'));
  try {
    store.put(GROUP_KIND, 'g1', group(1));
    store.put(GROUP_KIND, 'g1', { ...group(2), name: '改名后', memberBotIds: ['a'] });
    const revisions = store.listByIdPrefix<GroupChatRevision>(GROUP_REVISION_KIND, 'g1:');
    expect(revisions.map(rev => [rev.revision, rev.name, rev.memberBotIds])).toEqual([
      [1, '发布准备群', ['a', 'b']],
      [2, '改名后', ['a']],
    ]);
  } finally {
    store.close();
  }
});
