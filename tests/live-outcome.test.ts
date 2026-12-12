import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductStore } from '../src/storage/product-store.js';
import { modelStatus } from '../web/src/ModelStatusNote';

let dir: string;
let store: ProductStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-outcome-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function call(id: string, runId: string, status: string, createdAt: string, provider = 'openai', reason: string | null = null) {
  if (!store.get('task', runId)) store.put('task', runId, { taskId: runId, botId: 'b', status: 'succeeded', origin: 'chat' });
  store.db
    .prepare('INSERT INTO calls(id,run_id,status,created_at,provider,model_id,fallback_reason) VALUES(?,?,?,?,?,?,?)')
    .run(id, runId, status, createdAt, provider, 'm', reason);
}

test('the latest real run decides the live outcome; simulated calls are ignored', () => {
  expect(store.lastLiveOutcome()).toBeUndefined();
  call('a', 'run-1', 'error', '2026-10-17T14:32:19Z', 'openai', 'model_unavailable');
  call('b', 'run-1', 'error', '2026-10-17T14:32:20Z', 'openai', 'model_unavailable');
  expect(store.lastLiveOutcome()).toEqual({ state: 'failed', at: '2026-10-17T14:32:20Z', reason: 'model_unavailable' });
  call('c', 'run-2', 'error', '2026-10-17T15:16:41Z', 'openai', 'model_unavailable');
  call('d', 'run-2', 'done', '2026-10-17T15:16:44Z', 'minimax-cn');
  expect(store.lastLiveOutcome()).toEqual({ state: 'ok', at: '2026-10-17T15:16:44Z' });
  call('e', 'run-3', 'done', '2026-10-17T15:20:00Z', 'faux');
  expect(store.lastLiveOutcome()).toEqual({ state: 'ok', at: '2026-10-17T15:16:44Z' });
  call('f', 'run-4', 'reserved', '2026-10-17T15:30:00Z');
  expect(store.lastLiveOutcome()).toEqual({ state: 'pending', at: '2026-10-17T15:30:00Z' });
});

test('a run whose later model request failed counts as failed even after an earlier request succeeded', () => {
  // One chat run can make several model requests (tool loops); its last request decides the reply.
  call('a', 'run-1', 'done', '2026-10-17T15:00:00Z');
  call('b', 'run-1', 'error', '2026-10-17T15:00:05Z', 'openai', 'network');
  expect(store.lastLiveOutcome()).toEqual({ state: 'failed', at: '2026-10-17T15:00:05Z', reason: 'network' });
});

test('tied calls use ledger order across runs, ignoring newer simulated, orphan and cancelled calls', () => {
  const at = '2026-10-17T15:00:00Z';
  call('z', 'one', 'done', at);
  call('y', 'two', 'done', at);
  call('x', 'one', 'error', at, 'openai', 'network');
  call('w', 'one', 'done', at, 'faux');
  call('v', 'absent', 'done', at);
  store.remove('task', 'absent');
  expect(store.lastLiveOutcome()).toEqual({ state: 'failed', at, reason: 'network' });
  store.put('task', 'one', { taskId: 'one', botId: 'b', status: 'cancelled' });
  expect(store.lastLiveOutcome()).toEqual({ state: 'ok', at });
});

test('only conversation runs count: routines and summaries are skipped, and a stopped task is not a failure', () => {
  call('a', 'chat-run', 'done', '2026-10-18T01:00:00Z');
  store.put('task', 'routine-run', { taskId: 'routine-run', botId: 'b', status: 'failed', origin: 'routine' });
  call('b', 'routine-run', 'error', '2026-10-18T02:00:00Z', 'openai', 'network');
  store.put('task', 'summary-run', { taskId: 'summary-run', botId: 'b', status: 'failed', origin: 'summary' });
  call('c', 'summary-run', 'error', '2026-10-18T03:00:00Z', 'openai', 'network');
  store.put('task', 'stopped-run', { taskId: 'stopped-run', botId: 'b', status: 'cancelled', origin: 'chat' });
  call('d', 'stopped-run', 'error', '2026-10-18T04:00:00Z');
  expect(store.lastLiveOutcome()).toEqual({ state: 'ok', at: '2026-10-18T01:00:00Z' });
  store.put('task', 'legacy-run', { taskId: 'legacy-run', botId: 'b', status: 'failed' });
  call('e', 'legacy-run', 'error', '2026-10-18T05:00:00Z', 'openai', 'model_unavailable');
  expect(store.lastLiveOutcome()).toEqual({ state: 'failed', at: '2026-10-18T05:00:00Z', reason: 'model_unavailable' });
});

test('GET /api/status reports the last live outcome', async () => {
  const { openApplication } = await import('../src/app/bootstrap.js');
  const { createHttpServer } = await import('../src/api/routes.js');
  const appDir = await mkdtemp(join(tmpdir(), 'dailybot-outcome-app-'));
  const app = await openApplication({ dataDir: appDir, delayMs: 1 });
  const server = await createHttpServer(app);
  try {
    app.store.put('task', 'run-x', { taskId: 'run-x', botId: 'b', status: 'succeeded', origin: 'chat' });
    app.store.db
      .prepare('INSERT INTO calls(id,run_id,status,created_at,provider) VALUES(?,?,?,?,?)')
      .run('x', 'run-x', 'done', '2026-10-17T15:16:44Z', 'minimax-cn');
    const response = await server.inject({ method: 'GET', url: '/api/status' });
    expect(response.json().lastLiveOutcome).toEqual({ state: 'ok', at: '2026-10-17T15:16:44Z' });
  } finally {
    await server.close();
    await app.close();
    await rm(appDir, { recursive: true, force: true });
  }
});

test('the model status distinguishes unknown, simulation, unconfigured, unavailable, unverified, working and failing models', () => {
  const NOW = new Date('2026-10-17T16:00:00Z');
  expect(modelStatus('', NOW)).toEqual({ text: '', tone: 'unknown' });
  expect(modelStatus('simulation', NOW)).toEqual({ text: '开发模拟模式 · 回复不是真实模型', tone: 'simulation' });
  expect(modelStatus('unconfigured', NOW)).toEqual({ text: '未连接模型服务', tone: 'unconfigured' });
  expect(modelStatus('unavailable', NOW, undefined, { mode: 'unavailable', canRun: false, reason: '配额不足' }))
    .toEqual({ text: '模型服务暂不可用 · 配额不足', tone: 'unavailable' });
  expect(modelStatus('unavailable', NOW, undefined, { mode: 'unavailable', canRun: false }))
    .toEqual({ text: '模型服务暂不可用', tone: 'unavailable' });
  expect(modelStatus('live', NOW).text).toContain('还没有真实回复');
  const ok = modelStatus('live', NOW, { state: 'ok', at: '2026-10-17T15:16:44Z' });
  expect(ok.tone).toBe('ok');
  expect(ok.text).toContain('最近回复正常');
  expect(ok.text).toContain('23:16');
  expect(modelStatus('live', NOW, { state: 'ok', at: '2026-10-15T01:00:00Z' }).text).toContain('10月15日 09:00');
  const failed = modelStatus('live', NOW, { state: 'failed', at: '2026-10-17T14:32:20Z', reason: 'model_unavailable' });
  expect(failed.tone).toBe('failed');
  expect(failed.text).toContain('最近一次回复失败');
  // A failure without a model reason (tool error, result not saved) does not point at the model connection.
  const other = modelStatus('live', NOW, { state: 'failed', at: '2026-10-17T14:32:20Z' });
  expect(other.tone).toBe('idle');
  expect(other.text).toContain('原因见工作记录');
});

test('reply retries and delegated work count, and a stopped task with a pending request is not shown as replying', () => {
  store.put('task', 'retry-run', { taskId: 'retry-run', botId: 'b', status: 'failed', origin: 'reply' });
  call('a', 'retry-run', 'error', '2026-10-18T01:00:00Z', 'openai', 'network');
  expect(store.lastLiveOutcome()?.state).toBe('failed');
  store.put('task', 'child-run', { taskId: 'child-run', botId: 'b', status: 'succeeded', origin: 'delegation' });
  call('b', 'child-run', 'done', '2026-10-18T02:00:00Z');
  expect(store.lastLiveOutcome()).toEqual({ state: 'ok', at: '2026-10-18T02:00:00Z' });
  store.put('task', 'stopped-run', { taskId: 'stopped-run', botId: 'b', status: 'cancelled', origin: 'chat' });
  call('c', 'stopped-run', 'reserved', '2026-10-18T03:00:00Z');
  expect(store.lastLiveOutcome()).toEqual({ state: 'ok', at: '2026-10-18T02:00:00Z' });
});

test('a failed task is not a working reply even when its last model request succeeded', () => {
  // A successful request may only have asked for a tool; the next round can fail before any new call row
  // exists (budget exhausted, tool error, result not saved).
  store.put('task', 'tool-run', {
    taskId: 'tool-run', botId: 'b', status: 'failed', origin: 'chat', error: '模型调用预算已用完',
    modelFailure: { kind: 'budget' },
  });
  call('a', 'tool-run', 'done', '2026-10-18T06:00:00Z');
  const failed = store.lastLiveOutcome();
  expect(failed).toEqual({ state: 'failed', at: '2026-10-18T06:00:00Z', reason: 'budget' });
  store.put('task', 'open-run', { taskId: 'open-run', botId: 'b', status: 'running', origin: 'chat' });
  call('b', 'open-run', 'done', '2026-10-18T07:00:00Z');
  expect(store.lastLiveOutcome()).toEqual({ state: 'pending', at: '2026-10-18T07:00:00Z' });
});
