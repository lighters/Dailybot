import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BotDefinition } from '../src/contracts/domain.js';
import { ProductStore } from '../src/storage/product-store.js';
import { botStatus, retainBotList, sidebarNames } from '../web/src/bot-list';
import { presenceOf, presenceText } from '../web/src/presence';

let dir: string;
let store: ProductStore;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-activity-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
});
afterEach(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });

let clock = 0;
function task(id: string, botId: string, status: string, extra: Record<string, unknown> = {}): string {
  clock += 1;
  const createdAt = new Date(Date.UTC(2026, 9, 18, 0, 0, clock)).toISOString();
  store.put('task', id, { taskId: id, botId, status, createdAt, ...extra });
  return createdAt;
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
      c: { running: 2, lastFailed: false, current: { taskId: 'c2', status: 'running', prompt: '', createdAt: expect.any(String) } },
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

  it('breaks ties by admission order and picks the oldest running task even after a status change', () => {
    const createdAt = task('z-queued', 'a', 'queued');
    task('z-first', 'a', 'running', { createdAt });
    task('a-second', 'a', 'running', { createdAt });
    task('failed', 'a', 'failed', { createdAt });
    expect(store.botActivity().a).toMatchObject({ running: 3, lastFailed: true, current: { taskId: 'z-first' } });
    task('z-first', 'a', 'succeeded', { createdAt });
    expect(store.botActivity().a).toMatchObject({ running: 2, lastFailed: true, current: { taskId: 'a-second' } });
    store.remove('task', 'failed');
    expect(store.botActivity().a.lastFailed).toBe(false);
  });
});

function bot(botId: string, name: string, createdAt: string): BotDefinition {
  return {
    botId, ownerId: 'o', name, purpose: `${name}的职责`, profileVersion: 1, status: 'active', pinned: false, hidden: false,
    isMain: false, color: '#111', createdAt, updatedAt: createdAt,
  };
}

describe('sidebar presentation', () => {
  it('keeps chat inputs stable across activity updates but accepts any definition or ordering change', () => {
    const first = bot('a', '会议助手', '2026-10-01');
    const second = bot('b', '核对助手', '2026-10-01');
    const previous = [first, second];
    expect(retainBotList(previous, structuredClone(previous))).toBe(previous);
    for (const next of [
      [first], [second, first], [first, { ...second, hidden: true }], [{ ...first, name: '新名称' }, second],
      [first, { ...second, templateId: 'new' }], [{ ...first, status: 'archived' as const }, second],
    ]) expect(retainBotList(previous, next)).toBe(next);
  });

  it('numbers Bots that share a name, oldest first, and leaves unique names alone', () => {
    const bots = [bot('x', '会议助手', '2026-10-02'), bot('y', '研究助手', '2026-10-01'), bot('z', '会议助手', '2026-10-01')];
    expect(sidebarNames(bots)).toEqual({ x: '会议助手 · 2', y: '研究助手', z: '会议助手' });
    const tied = [bot('q', '会议助手', '2026-10-01'), bot('p', '会议助手', '2026-10-01')];
    expect(sidebarNames(tied)).toEqual({ p: '会议助手', q: '会议助手 · 2' });
  });

  it('marks a past failure only while the Bot is idle; the avatar ring covers work in progress', () => {
    expect(botStatus(undefined)).toBeUndefined();
    expect(botStatus({ running: 0, lastFailed: false })).toBeUndefined();
    expect(botStatus({ running: 1, lastFailed: true })).toBeUndefined();
    expect(botStatus({ running: 0, lastFailed: true })).toEqual({ tone: 'failed', label: '上次任务失败' });
  });
});

describe('the task a Bot is on now', () => {
  const step = (taskId: string, toolCallId: string, label: string, status: 'running' | 'succeeded', startedAt: string) =>
    store.put('task-step', `${taskId}:${toolCallId}`, { taskId, toolCallId, toolName: 'library_read', label, status, startedAt });

  it('is its oldest running task, with the step still running', () => {
    task('c1', 'c', 'succeeded');
    const createdAt = task('c2', 'c', 'running', { prompt: '生成晨报' });
    task('c3', 'c', 'running', { prompt: '整理纪要' });
    task('c4', 'c', 'queued', { prompt: '汇总进展' });
    step('c2', 's1', '检索资料', 'succeeded', '2026-10-18T00:00:01Z');
    step('c2', 's2', '读取资料', 'running', '2026-10-18T00:00:02Z');
    step('c3', 's3', '读取网页', 'running', '2026-10-18T00:00:03Z');
    expect(store.botActivity().c).toEqual({
      running: 3, lastFailed: false,
      current: { taskId: 'c2', status: 'running', prompt: '生成晨报', createdAt, step: '读取资料' },
    });
  });

  it('is the last finished step once no step is running, and no step before the first tool call', () => {
    task('d1', 'd', 'running', { prompt: '甲' });
    step('d1', 's1', '检索资料', 'succeeded', '2026-10-18T00:00:01Z');
    step('d1', 's2', '读取资料', 'succeeded', '2026-10-18T00:00:02Z');
    expect(store.botActivity().d.current?.step).toBe('读取资料');
    task('e1', 'e', 'running', { prompt: '乙' });
    expect(store.botActivity().e.current).toEqual(expect.not.objectContaining({ step: expect.anything() }));
  });

  it('falls back to the oldest queued task while nothing runs, and is absent for an idle Bot', () => {
    task('f1', 'f', 'queued', { prompt: '先' });
    task('f2', 'f', 'queued', { prompt: '后' });
    task('g1', 'g', 'failed');
    const activity = store.botActivity();
    expect(activity.f.current).toEqual({ taskId: 'f1', status: 'queued', prompt: '先', createdAt: expect.any(String) });
    expect(activity.g).toEqual({ running: 0, lastFailed: true });
    expect('current' in activity.g).toBe(false);
  });
});

const NOW = new Date('2026-10-21T10:00:12+08:00');
const since = '2026-10-21T10:00:00+08:00';

describe('presence', () => {
  const on = (status: 'running' | 'queued') => ({
    running: 1, lastFailed: false, current: { taskId: 't', status, prompt: '甲', createdAt: since },
  });

  it('rings a working or waiting avatar, and nothing else', () => {
    expect(presenceOf(on('running'))).toBe('running');
    expect(presenceOf(on('queued'))).toBe('queued');
    expect(presenceOf({ running: 0, lastFailed: true })).toBeUndefined();
    expect(presenceOf(undefined)).toBeUndefined();
  });

  it('says who is on which step, for how long, and what else waits', () => {
    const activity = {
      running: 2, lastFailed: false,
      current: { taskId: 't', status: 'running' as const, prompt: '生成晨报', createdAt: since, step: '读取资料' },
    };
    expect(presenceText('Daily', activity, NOW)).toEqual({
      headline: 'Daily 正在读取资料',
      detail: '「生成晨报」· 已用 12 秒 · 另有 1 项任务 · 关掉页面也会继续',
    });
  });

  it('says 正在处理 before the first step, 排队中 while waiting, and shortens long requests', () => {
    const long = 'a'.repeat(30);
    const thinking = { ...on('running'), current: { taskId: 't', status: 'running' as const, prompt: long, createdAt: since } };
    expect(presenceText('Daily', thinking, NOW)).toEqual({
      headline: 'Daily 正在处理',
      detail: `「${'a'.repeat(28)}…」· 已用 12 秒 · 关掉页面也会继续`,
    });
    const waiting = { ...on('queued'), current: { taskId: 't', status: 'queued' as const, prompt: '汇总进展', createdAt: since } };
    expect(presenceText('周报助手', waiting, NOW)).toEqual({ headline: '周报助手 排队中', detail: '「汇总进展」· 等前面的任务完成' });
  });

  it('is silent for an idle assistant, whatever happened last', () => {
    expect(presenceText('Daily', { running: 0, lastFailed: true }, NOW)).toBeUndefined();
    expect(presenceText('Daily', undefined, NOW)).toBeUndefined();
  });
});
