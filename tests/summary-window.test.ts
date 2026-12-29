import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { BotService } from '../src/bots/service.js';
import { SummaryService, updateContextSettings } from '../src/bots/summary.js';
import { ProductStore } from '../src/storage/product-store.js';
import { TaskService } from '../src/tasks/service.js';
import { buildModelInput } from '../src/runtime/instructions.js';

let dir: string;
let store: ProductStore;
let tasks: TaskService;
let summaries: SummaryService;
let botId: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dailybot-summary-window-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  const bots = new BotService(store);
  botId = bots.create({ name: '对话助手' }, 'bot').bot.botId;
  tasks = new TaskService(store, bots, 10, 1);
  summaries = new SummaryService(store, tasks, bots);
  tasks.setSummaryService(summaries);
  updateContextSettings(store, { autoSummary: true });
});
afterEach(() => {
  store.close();
  rmSync(dir, { force: true, recursive: true });
});
function seed(count = 42) {
  for (let i = 0; i < count; i++) store.message(botId, i % 2 ? 'assistant' : 'user', '第' + (i + 1) + '条消息');
}

test('summaries contain only the selected chat window, never a second history or private library/plan', () => {
  seed();
  store.put('bot-library', 'note', { botId, title: '不外带笔记', content: '资料原文', revision: 1, id: 'note' });
  store.put('bot-routine', 'plan', { botId, id: 'plan', name: '密件例行', prompt: '内部待办', intervalMinutes: 60 });
  const summary = summaries.maybeAdmit(botId)!;
  const input = buildModelInput(summary);
  expect(summary.history).toHaveLength(0);
  expect(input.match(/第42条消息/gu)).toHaveLength(1);
  expect(input).not.toMatch(/不外带笔记|资料原文|内部待办/);
  expect(summary.maxRequests).toBe(1);
});

test('a clipped window cannot advance its cursor past unread rows or cut off the final instruction', () => {
  for (let i = 1; i <= 50; i++) store.message(botId, 'user', '材料' + i + '号：' + '测'.repeat(5_000));
  const first = summaries.maybeAdmit(botId)!;
  expect(first.prompt.length).toBeLessThanOrEqual(24_000);
  expect(first.prompt).toContain('最新对话摘要');
  tasks.finish(first.taskId, 'succeeded', '上一次摘要');
  const cut = summaries.getLatest(botId)!.throughSeq;
  expect(cut).toBeGreaterThan(0);
  expect(cut).toBeLessThan(10);
  expect(first.prompt).toContain('材料' + cut + '号');
  expect(first.prompt).not.toContain('材料' + (cut + 1) + '号');
  const next = summaries.maybeAdmit(botId)!;
  expect(next.prompt).toContain('材料' + (cut + 1) + '号');
  expect(next.prompt).toContain('上一次摘要');
});

test('an oversized single answer is continued, with no skipped text or unpaired surrogate', () => {
  store.message(botId, 'assistant', '起始' + '🎨'.repeat(13_000) + '最后的信息');
  seed();
  const start = summaries.maybeAdmit(botId)!;
  expect(start.prompt).toContain('起始');
  expect(start.prompt).not.toContain('最后的信息');
  expect(start.prompt).not.toMatch(/[\ud800-\udfff]/u);
  tasks.finish(start.taskId, 'succeeded', '已整理第一段');
  expect(summaries.getLatest(botId)!.throughSeq).toBe(0);
  const end = summaries.maybeAdmit(botId)!;
  expect(end.prompt).toContain('🎨最后的信息');
  expect(end.prompt).not.toContain('起始');
  expect((start.prompt + end.prompt).match(/🎨/gu)).toHaveLength(13_000);
  tasks.finish(end.taskId, 'succeeded', '已覆盖整条消息');
  expect(summaries.getLatest(botId)?.partial).toBeUndefined();
  expect(summaries.getLatest(botId)?.throughSeq).toBe(43);
});

test('a failed or stopped background attempt releases its reservation and a later chat can advance', () => {
  seed();
  const first = summaries.maybeAdmit(botId)!;
  tasks.finish(first.taskId, 'failed', undefined, '第一次未完成');
  expect(store.list('summary-in-flight')).toHaveLength(0);
  store.message(botId, 'user', '后来又有新内容');
  const second = summaries.maybeAdmit(botId)!;
  expect(second.taskId).not.toEqual(first.taskId);
  tasks.requestCancel(second.taskId);
  tasks.settleCancel(second.taskId);
  expect(store.list('summary-in-flight')).toHaveLength(0);
  store.message(botId, 'user', '第三次机会');
  const final = summaries.maybeAdmit(botId)!;
  tasks.finish(final.taskId, 'succeeded', '已经生成');
  expect(summaries.getLatest(botId)?.sourceTaskId).toBe(final.taskId);
  expect(store.list('summary-in-flight')).toHaveLength(0);
});

test('recall invalidates old summaries and stops in-flight compression before it can restore recalled content', () => {
  const secret = tasks.send(botId, '要撤回的内容', 'first');
  tasks.finish(secret.taskId, 'succeeded', '回复也要排除');
  seed();
  const old = summaries.maybeAdmit(botId)!;
  tasks.finish(old.taskId, 'succeeded', '包含要撤回的内容');
  seed();
  const inFlight = summaries.maybeAdmit(botId)!;
  const recall = tasks.recall(botId, store.taskMessageIds(secret.taskId, 'user')[0]);
  expect(recall.alsoStop).toContain(inFlight.taskId);
  tasks.finish(inFlight.taskId, 'succeeded', '迟到摘要');
  expect(summaries.getLatest(botId)).toBeUndefined();
  expect(tasks.send(botId, '再试一次', 'next').summarySnapshot).toBeUndefined();
  const replacement = summaries.maybeAdmit(botId)!;
  expect(replacement.prompt).not.toMatch(/要撤回的内容|回复也要排除|迟到摘要/);
  expect(replacement.taskId).not.toBe(old.taskId);
});

test('disabling optional summaries before completion discards the outstanding summary', () => {
  seed();
  const summary = summaries.maybeAdmit(botId)!;
  updateContextSettings(store, { autoSummary: false });
  tasks.finish(summary.taskId, 'succeeded', '不再使用');
  expect(summaries.getLatest(botId)).toBeUndefined();
  expect(store.list('summary-in-flight')).toHaveLength(0);
  expect(summaries.maybeAdmit(botId)).toBeUndefined();
});
