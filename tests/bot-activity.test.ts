import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BotDefinition } from '../src/contracts/domain.js';
import { ProductStore } from '../src/storage/product-store.js';
import { botStatus, sidebarNames } from '../web/src/bot-list';

let dir: string;
let store: ProductStore;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-activity-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
});
afterEach(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });

let clock = 0;
function task(id: string, botId: string, status: string, extra: Record<string, unknown> = {}) {
  clock += 1;
  store.put('task', id, { taskId: id, botId, status, createdAt: new Date(Date.UTC(2026, 9, 18, 0, 0, clock)).toISOString(), ...extra });
}

describe('bot activity from task records', () => {
  it('counts running work per Bot and reports whether its latest task failed', () => {
    task('a1', 'a', 'succeeded');
    task('a2', 'a', 'failed');
    task('b1', 'b', 'failed');
    task('b2', 'b', 'succeeded');
    task('c1', 'c', 'succeeded');
    task('c2', 'c', 'running');
    task('c3', 'c', 'queued');
    expect(store.botActivity()).toEqual({
      a: { running: 0, lastFailed: true },
      b: { running: 0, lastFailed: false },
      c: { running: 2, lastFailed: false },
    });
  });

  it('does not call a Bot failed when its plan was saved and only the reply failed', () => {
    task('d1', 'd', 'failed', { routineResult: { action: 'create', routineId: 'r', summary: '已创建' } });
    expect(store.botActivity().d).toEqual({ running: 0, lastFailed: false });
  });

  it('picks the latest task by creation time, not by storage order', () => {
    store.put('task', 'late', { taskId: 'late', botId: 'e', status: 'succeeded', createdAt: '2026-10-18T02:00:00Z' });
    store.put('task', 'early', { taskId: 'early', botId: 'e', status: 'failed', createdAt: '2026-10-18T01:00:00Z' });
    expect(store.botActivity().e.lastFailed).toBe(false);
  });
});

function bot(botId: string, name: string, createdAt: string): BotDefinition {
  return {
    botId, ownerId: 'o', name, purpose: `${name}的职责`, profileVersion: 1, status: 'active', pinned: false, hidden: false,
    isMain: false, color: '#111', createdAt, updatedAt: createdAt,
  };
}

describe('sidebar presentation', () => {
  it('numbers Bots that share a name, oldest first, and leaves unique names alone', () => {
    const bots = [bot('x', '会议助手', '2026-10-02'), bot('y', '研究助手', '2026-10-01'), bot('z', '会议助手', '2026-10-01')];
    expect(sidebarNames(bots)).toEqual({ x: '会议助手 · 2', y: '研究助手', z: '会议助手' });
    const tied = [bot('q', '会议助手', '2026-10-01'), bot('p', '会议助手', '2026-10-01')];
    expect(sidebarNames(tied)).toEqual({ p: '会议助手', q: '会议助手 · 2' });
  });

  it('describes work in progress before a past failure', () => {
    expect(botStatus(undefined)).toBeUndefined();
    expect(botStatus({ running: 0, lastFailed: false })).toBeUndefined();
    expect(botStatus({ running: 1, lastFailed: true })).toEqual({ tone: 'running', label: '正在处理' });
    expect(botStatus({ running: 0, lastFailed: true })).toEqual({ tone: 'failed', label: '上次任务失败' });
  });
});
