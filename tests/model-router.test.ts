import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels } from '@earendil-works/pi-ai';
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import { ModelHealth } from '../src/models/routing/health.js';
import { ROUTING_POLICY_VERSION } from '../src/models/routing/policy.js';
import { ModelRouter } from '../src/models/routing/router.js';
import { ProductStore } from '../src/storage/product-store.js';

const NOW = new Date('2026-10-16T12:00:00.000Z');
const FAST_CONTEXT_WINDOW = 1000;
const LONG_PROMPT = 'a'.repeat(3200);

let dir: string;
let store: ProductStore;
let health: ModelHealth;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dailybot-router-'));
  store = new ProductStore(join(dir, 'product.sqlite'));
  health = new ModelHealth(store);
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

function cost(output: number) {
  return { input: 1, output, cacheRead: 0, cacheWrite: 0 };
}

function catalog() {
  const models = createModels();
  const a = fauxProvider({
    provider: 'fake-a',
    models: [
      { id: 'a-strong', reasoning: true, contextWindow: 200_000, cost: cost(30) },
      { id: 'a-fast', contextWindow: FAST_CONTEXT_WINDOW, cost: cost(5) },
    ],
  });
  const b = fauxProvider({
    provider: 'fake-b',
    models: [{ id: 'b-economy', contextWindow: 200_000, cost: cost(1) }],
  });
  models.setProvider(a.provider);
  models.setProvider(b.provider);
  return models;
}

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    taskId: 't1',
    runId: 'r1',
    botId: 'b1',
    revision: 1,
    prompt: '你好',
    botSnapshot: { isMain: false },
    history: [],
    status: 'queued',
    phase: 'queued',
    maxRequests: 6,
    delayMs: 0,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    origin: 'chat',
    ...overrides,
  } as TaskRecord;
}

test('route is undefined before any provider is available', async () => {
  const router = new ModelRouter({ models: createModels(), health, now: () => NOW });
  await router.refresh();
  expect(router.route(task())).toBeUndefined();
  expect(router.connected()).toBe(false);
});

test.each(['success', 'failure'] as const)('a late refresh %s cannot replace the newer selection list', async outcome => {
  const models = catalog();
  const oldModels = await models.getAvailable('fake-a');
  const newModels = outcome === 'success' ? [] : await models.getAvailable('fake-b');
  let finishOldRead!: (value: typeof oldModels) => void;
  let failOldRead!: (error: Error) => void;
  const delayed = new Promise<typeof oldModels>((resolve, reject) => {
    finishOldRead = resolve;
    failOldRead = reject;
  });
  vi.spyOn(models, 'getAvailable').mockReturnValueOnce(delayed).mockResolvedValueOnce(newModels);
  const router = new ModelRouter({ models, health, now: () => NOW });
  const previous = router.refresh();
  await router.refresh();
  const choices = newModels.map(model => ({ providerId: model.provider, modelId: model.id }));
  expect(router.selectableModels()).toEqual(choices);

  if (outcome === 'success') {
    finishOldRead(oldModels);
    await previous;
  } else {
    const failure = new Error('old catalog read failed');
    failOldRead(failure);
    await expect(previous).rejects.toBe(failure);
  }
  expect(router.selectableModels()).toEqual(choices);
  expect(router.connected()).toBe(choices.length > 0);
});

test('refresh builds candidates from available models and excludes faux', async () => {
  const models = catalog();
  models.setProvider(fauxProvider({ models: [{ id: 'faux-1', cost: cost(1) }] }).provider);
  const router = new ModelRouter({ models, health, now: () => NOW });
  await router.refresh();
  const route = router.route(task());
  expect(route).toEqual({
    tier: 'fast',
    policyVersion: ROUTING_POLICY_VERSION,
    routedAt: NOW.toISOString(),
    candidates: [
      { providerId: 'fake-a', modelId: 'a-fast', subscription: false, crossTier: false },
      { providerId: 'fake-b', modelId: 'b-economy', subscription: false, crossTier: true },
      { providerId: 'fake-a', modelId: 'a-strong', subscription: false, crossTier: true },
    ],
  });
  expect(router.connected()).toBe(true);
});

test('long inputs upgrade fast tasks to strong', async () => {
  const router = new ModelRouter({ models: catalog(), health, now: () => NOW });
  await router.refresh();
  expect(router.route(task())?.tier).toBe('fast');
  const upgraded = router.route(task({ prompt: LONG_PROMPT }));
  expect(upgraded?.tier).toBe('strong');
  expect(upgraded?.candidates[0]).toMatchObject({ modelId: 'a-strong', crossTier: false });
});

test('preview reports the first candidate per tier', async () => {
  const router = new ModelRouter({ models: catalog(), health, now: () => NOW });
  await router.refresh();
  const preview = router.preview();
  expect(preview.strong).toMatchObject({ providerId: 'fake-a', modelId: 'a-strong' });
  expect(preview.fast).toMatchObject({ providerId: 'fake-a', modelId: 'a-fast' });
  expect(preview.economy).toMatchObject({ providerId: 'fake-b', modelId: 'b-economy' });
});

test('a provider marked needs_reauth disappears from new routes', async () => {
  const router = new ModelRouter({ models: catalog(), health, now: () => NOW });
  await router.refresh();
  health.markNeedsReauth('fake-a', NOW);
  const route = router.route(task());
  expect(route?.candidates.map((candidate) => candidate.providerId)).toEqual(['fake-b']);
});

test('a catalog whose every provider needs reauth routes nothing and is not connected', async () => {
  const router = new ModelRouter({ models: catalog(), health, now: () => NOW });
  await router.refresh();
  health.markNeedsReauth('fake-a', NOW);
  health.markNeedsReauth('fake-b', NOW);
  expect(router.route(task())).toBeUndefined();
  expect(router.connected()).toBe(false);
});

test('a catalog of only unsuitable models routes nothing and is not connected', async () => {
  const models = createModels();
  const audio = fauxProvider({ provider: 'fake-audio', models: [{ id: 'voice-realtime', cost: cost(5) }] });
  models.setProvider(audio.provider);
  const router = new ModelRouter({ models, health, now: () => NOW });
  await router.refresh();
  expect(router.route(task())).toBeUndefined();
  expect(router.connected()).toBe(false);
});
