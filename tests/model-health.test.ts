import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ModelHealth } from '../src/models/routing/health.js';
import { ProductStore } from '../src/storage/product-store.js';

let dir: string;
let dbPath: string;
let store: ProductStore;
const T0 = new Date('2026-10-16T08:00:00.000Z');
const T1 = new Date('2026-10-16T08:05:00.000Z');

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-health-'));
  dbPath = join(dir, 'product.sqlite');
  store = new ProductStore(dbPath);
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

test('consecutive failures accumulate and a success resets them', () => {
  const health = new ModelHealth(store);
  health.recordFailure('openai', 'm1', 'rate_limit', T0);
  health.recordFailure('openai', 'm1', 'server_error', T1);
  expect(store.get('model-health', 'openai/m1')).toEqual({
    providerId: 'openai',
    modelId: 'm1',
    lastFailureAt: T1.toISOString(),
    reason: 'server_error',
    consecutiveFailures: 2,
  });
  health.recordSuccess('openai', 'm1', T1);
  expect(health.snapshot().failures).toEqual({});
  expect(store.get('model-health', 'openai/m1')).toBeUndefined();
});

test('an auth failure marks the provider as needing re-login', () => {
  const health = new ModelHealth(store);
  expect(health.needsReauth('openai')).toBe(false);
  health.recordFailure('openai', 'm1', 'auth', T0);
  expect(health.needsReauth('openai')).toBe(true);
  expect(store.get('provider-health', 'openai')).toEqual({ status: 'needs_reauth', since: T0.toISOString() });
  expect(health.snapshot().needsReauth).toEqual(new Set(['openai']));
});

test('clearProvider only removes that provider records', () => {
  const health = new ModelHealth(store);
  health.recordFailure('openai', 'm1', 'auth', T0);
  health.recordFailure('openai', 'm2', 'network', T0);
  health.recordFailure('anthropic', 'c1', 'network', T0);
  health.markNeedsReauth('anthropic', T0);
  health.clearProvider('openai');
  const snapshot = health.snapshot();
  expect(Object.keys(snapshot.failures)).toEqual(['anthropic/c1']);
  expect(snapshot.failures['anthropic/c1']).toEqual({ lastFailureAt: T0.toISOString(), reason: 'network' });
  expect(snapshot.needsReauth).toEqual(new Set(['anthropic']));
});

test('records survive reopening the store', () => {
  new ModelHealth(store).recordFailure('openai', 'm1', 'auth', T0);
  store.close();
  store = new ProductStore(dbPath);
  const snapshot = new ModelHealth(store).snapshot();
  expect(snapshot.failures).toEqual({ 'openai/m1': { lastFailureAt: T0.toISOString(), reason: 'auth' } });
  expect(snapshot.needsReauth).toEqual(new Set(['openai']));
});

test('a success is remembered as served until the provider is reconnected', () => {
  const health = new ModelHealth(store);
  health.recordFailure('openai', 'm1', 'model_unavailable', T0);
  health.recordSuccess('openai', 'm1', T1);
  health.recordSuccess('minimax', 'x', T1);
  const snapshot = health.snapshot();
  expect(snapshot.failures).toEqual({});
  expect(snapshot.served).toEqual({ 'openai/m1': { lastSuccessAt: T1.toISOString() }, 'minimax/x': { lastSuccessAt: T1.toISOString() } });
  health.clearProvider('openai');
  expect(health.snapshot().served).toEqual({ 'minimax/x': { lastSuccessAt: T1.toISOString() } });
});
