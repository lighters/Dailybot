import { expect, test } from 'vitest';
import type { TaskRecord } from '../src/contracts/domain.js';
import {
  classifyTask,
  estimateInputTokens,
  rankCandidates,
  tierOf,
  type CatalogModel,
  type HealthSnapshot,
  type Tier,
} from '../src/models/routing/policy.js';

const NOW = new Date('2026-10-16T12:00:00.000Z');
const NO_HEALTH: HealthSnapshot = { failures: {}, needsReauth: new Set() };

function model(providerId: string, modelId: string, overrides: Partial<CatalogModel> = {}): CatalogModel {
  return {
    providerId,
    modelId,
    name: modelId,
    reasoning: false,
    contextWindow: 200_000,
    outputPrice: 5,
    subscription: false,
    ...overrides,
  };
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

function ids(models: readonly CatalogModel[], tier: Tier, health = NO_HEALTH) {
  return rankCandidates(models, health, tier, NOW).map((candidate) => `${candidate.providerId}/${candidate.modelId}`);
}

test('tierOf follows price bands and reasoning', () => {
  expect(tierOf(model('p', 'm', { outputPrice: 1.5 }))).toBe('economy');
  expect(tierOf(model('p', 'm', { outputPrice: 2.5 }))).toBe('fast');
  expect(tierOf(model('p', 'm', { outputPrice: 15 }))).toBe('fast');
  expect(tierOf(model('p', 'm', { outputPrice: 16, reasoning: true }))).toBe('strong');
  expect(tierOf(model('p', 'm', { outputPrice: 16, reasoning: false }))).toBe('fast');
  expect(tierOf(model('p', 'm', { outputPrice: 81, reasoning: true }))).toBeUndefined();
  const subscription = { outputPrice: undefined, subscription: true };
  expect(tierOf(model('p', 'm', { ...subscription, reasoning: true }))).toBe('strong');
  expect(tierOf(model('p', 'm', { ...subscription, reasoning: false }))).toBe('fast');
});

test('tierOf puts unpriced non-subscription models in economy and excludes negative prices', () => {
  expect(tierOf(model('p', 'm', { outputPrice: undefined, reasoning: true }))).toBe('economy');
  expect(tierOf(model('p', 'm', { outputPrice: undefined, reasoning: false }))).toBe('economy');
  expect(tierOf(model('p', 'm', { outputPrice: -1 }))).toBeUndefined();
});

test('Magpie unknown and expensive models cannot outrank a known cheap model in economy', () => {
  const cheap = model('minimax-cn', 'MiniMax-M3', { outputPrice: 1 });
  const fable = model('magpie', 'cursor/claude-fable-5-1@1m', { outputPrice: undefined, reasoning: true });
  expect(tierOf(fable)).toBe('strong');
  expect(ids([cheap, fable], 'economy')[0]).toBe('minimax-cn/MiniMax-M3');
  expect(tierOf({ ...fable, outputPrice: 25, reasoning: false })).toBe('strong');
  expect(ids([cheap, { ...fable, outputPrice: 25 }], 'economy')[0]).toBe('minimax-cn/MiniMax-M3');
});

test('classifyTask applies rules in order', () => {
  expect(classifyTask(task({ origin: 'summary' }))).toBe('economy');
  expect(classifyTask(task({ origin: 'reply' }))).toBe('economy');
  expect(classifyTask(task({ origin: 'delegation' }))).toBe('strong');
  const delegationContext = [{ botId: 'b2', name: '会议助手', purpose: '纪要', profileVersion: 1 }];
  const main = { isMain: true } as TaskRecord['botSnapshot'];
  const handoff = task({ prompt: '让「会议助手」负责：整理纪要', botSnapshot: main, delegationContext });
  expect(classifyTask(handoff)).toBe('strong');
  expect(classifyTask({ ...handoff, origin: undefined })).toBe('strong');
  expect(classifyTask(task({ prompt: '让「会议助手」负责：整理纪要', botSnapshot: main }))).toBe('fast');
  expect(classifyTask(task({ origin: 'routine', capabilities: { web: true } }))).toBe('fast');
  expect(classifyTask(task())).toBe('fast');
});

test('estimateInputTokens counts CJK at two chars per token and others at four', () => {
  expect(estimateInputTokens(task({ prompt: '你好世界' }))).toBe(2);
  expect(estimateInputTokens(task({ prompt: 'abcdefgh' }))).toBe(2);
  const withHistory = task({ prompt: 'abcd', history: [{ role: 'user', content: '你好' }] });
  expect(estimateInputTokens(withHistory)).toBe(2);
  const withSummary = task({
    prompt: 'abcd',
    summarySnapshot: { version: 1, content: 'abcd', throughSeq: 1 },
    librarySnapshot: [{ noteId: 'n', revision: 1, title: 'abcd', length: 9 }],
  });
  expect(estimateInputTokens(withSummary)).toBe(3);
  // Memories go into the input too; with shared ones every task can carry up to a hundred.
  const withMemory = task({ prompt: 'abcd', memoryContext: [{ id: 'm', content: '称呼我小林', revision: 1, when: '写信时', shared: true }] });
  expect(estimateInputTokens(withMemory)).toBe(5);
});

test('rankCandidates prefers healthy, subscription, then price', () => {
  const strong = (p: string, m: string, outputPrice: number, subscription = false) =>
    model(p, m, { reasoning: true, outputPrice, subscription });
  const catalog = [strong('a', 'cheap', 20), strong('b', 'dear', 70), strong('c', 'sub', 30, true), strong('d', 'mid', 50)];
  expect(ids(catalog, 'strong')).toEqual(['c/sub', 'b/dear', 'd/mid']);
  const fast = [model('b', 'x', { outputPrice: 9 }), model('a', 'y', { outputPrice: 3 }), model('a', 'z', { outputPrice: 3 })];
  expect(ids(fast, 'fast')).toEqual(['a/y', 'a/z', 'b/x']);
});

test('recent failures sort last and needs_reauth providers are excluded', () => {
  const catalog = [model('a', 'one', { outputPrice: 3 }), model('b', 'two', { outputPrice: 4 }), model('c', 'three', { outputPrice: 5 })];
  const tenMinutesAgo = new Date(NOW.getTime() - 10 * 60_000).toISOString();
  const sixteenMinutesAgo = new Date(NOW.getTime() - 16 * 60_000).toISOString();
  const recent: HealthSnapshot = { failures: { 'a/one': { lastFailureAt: tenMinutesAgo } }, needsReauth: new Set() };
  expect(ids(catalog, 'fast', recent)).toEqual(['b/two', 'c/three', 'a/one']);
  const stale: HealthSnapshot = { failures: { 'a/one': { lastFailureAt: sixteenMinutesAgo } }, needsReauth: new Set() };
  expect(ids(catalog, 'fast', stale)).toEqual(['a/one', 'b/two', 'c/three']);
  const reauth: HealthSnapshot = { failures: {}, needsReauth: new Set(['a', 'b']) };
  expect(ids(catalog, 'fast', reauth)).toEqual(['c/three']);
});

test('direct providers win over aggregators for the same model', () => {
  const opus = { reasoning: true, outputPrice: 25 };
  const catalog = [
    model('openrouter', 'anthropic/claude-opus-x', opus),
    model('anthropic', 'claude-opus-x-20261001', opus),
  ];
  expect(ids(catalog, 'strong')).toEqual(['anthropic/claude-opus-x-20261001']);
});

test('aggregator models are kept when no direct provider offers them', () => {
  const catalog = [model('openrouter', 'anthropic/claude-opus-x', { reasoning: true, outputPrice: 25 })];
  expect(ids(catalog, 'strong')).toEqual(['openrouter/anthropic/claude-opus-x']);
});

test('cross-tier fill takes the lower tier first, keeps the tier price order, and is marked', () => {
  const catalog = [
    model('a', 'big', { reasoning: true, outputPrice: 30 }),
    model('b', 'f1', { outputPrice: 5 }),
    model('c', 'f2', { outputPrice: 6 }),
    model('d', 'e1', { outputPrice: 1 }),
  ];
  const route = rankCandidates(catalog, NO_HEALTH, 'strong', NOW);
  expect(route.map((candidate) => [candidate.modelId, candidate.crossTier])).toEqual([
    ['big', false],
    ['f2', true],
    ['f1', true],
  ]);
  const onlyStrong = [
    model('a', 'big1', { reasoning: true, outputPrice: 30 }),
    model('b', 'big2', { reasoning: true, outputPrice: 40 }),
  ];
  const fastRoute = rankCandidates(onlyStrong, NO_HEALTH, 'fast', NOW);
  expect(fastRoute).toHaveLength(2);
  expect(fastRoute.every((candidate) => candidate.crossTier)).toBe(true);
});

test('returns at most three candidates and an empty list when nothing is connected', () => {
  const many = ['a', 'b', 'c', 'd', 'e'].map((provider) => model(provider, 'm', { outputPrice: 5 }));
  expect(rankCandidates(many, NO_HEALTH, 'fast', NOW)).toHaveLength(3);
  expect(rankCandidates([], NO_HEALTH, 'fast', NOW)).toEqual([]);
});

test('excludes models that are not suitable for chat routing', () => {
  const unsuitable = [
    'o1-pro',
    'o3-pro',
    'o3-deep-research',
    'gpt-realtime-2.1',
    'gpt-4o-audio-preview',
    'gpt-4o-mini-tts',
    'gpt-4o-transcribe',
    'gpt-image-1',
    'gemini-2.5-flash-image-preview',
    'text-embedding-3-large',
    'omni-moderation-latest',
    'gpt-4o-search-preview',
    'gemini-2.5-computer-use-preview-10-2025',
    'auto-beta',
    'model-router',
  ];
  const catalog = [...unsuitable.map((id) => model('p', id)), model('openrouter', 'openrouter/auto'), model('p', 'chat-ok')];
  expect(ids(catalog, 'fast')).toEqual(['p/chat-ok']);
  expect(ids([model('google', 'gemini-2.5-pro', { reasoning: true, outputPrice: 10 })], 'fast')).toEqual(['google/gemini-2.5-pro']);
});

test('keeps one same-provider alias and prefers the undated id', () => {
  const haiku = { outputPrice: 5 };
  const catalog = [model('anthropic', 'claude-haiku-4-5-20251001', haiku), model('anthropic', 'claude-haiku-4-5', haiku)];
  expect(ids(catalog, 'fast')).toEqual(['anthropic/claude-haiku-4-5']);
  const datedOnly = [model('a', 'm-2026-01-01'), model('a', 'm-2026-03-01')];
  expect(ids(datedOnly, 'fast')).toEqual(['a/m-2026-03-01']);
  const otherProvider = [model('a', 'm'), model('b', 'm-20260101')];
  expect(ids(otherProvider, 'fast')).toEqual(['a/m', 'b/m-20260101']);
});

test('a model the provider refused stays demoted for a day, transient failures only for the health window', () => {
  const catalog = [model('a', 'one', { outputPrice: 3 }), model('b', 'two', { outputPrice: 4 })];
  const twoHoursAgo = new Date(NOW.getTime() - 2 * 60 * 60_000).toISOString();
  const refused: HealthSnapshot = {
    failures: { 'a/one': { lastFailureAt: twoHoursAgo, reason: 'model_unavailable' } },
    needsReauth: new Set(),
  };
  expect(ids(catalog, 'fast', refused)).toEqual(['b/two', 'a/one']);
  const transient: HealthSnapshot = { failures: { 'a/one': { lastFailureAt: twoHoursAgo, reason: 'network' } }, needsReauth: new Set() };
  expect(ids(catalog, 'fast', transient)).toEqual(['a/one', 'b/two']);
  const dayAgo = new Date(NOW.getTime() - 25 * 60 * 60_000).toISOString();
  const expired: HealthSnapshot = { failures: { 'a/one': { lastFailureAt: dayAgo, reason: 'model_unavailable' } }, needsReauth: new Set() };
  expect(ids(catalog, 'fast', expired)).toEqual(['a/one', 'b/two']);
});

test('one provider cannot take every candidate slot while another connected provider can answer', () => {
  // Reproduces issue #1: a ChatGPT subscription outranks every API-key model, so three refused
  // subscription models used to fill all three attempts and DeepSeek was never tried.
  const subscription = { outputPrice: undefined, subscription: true };
  const catalog = [
    model('openai', 'gpt-4.1', subscription),
    model('openai', 'o3-mini', subscription),
    model('openai', 'gpt-4o', subscription),
    model('openai', 'o4-mini', subscription),
    model('deepseek', 'deepseek-chat', { outputPrice: 1.1 }),
  ];
  const route = ids(catalog, 'fast');
  expect(route).toHaveLength(3);
  expect(route.filter((id) => id.startsWith('openai/'))).toHaveLength(2);
  expect(route).toContain('deepseek/deepseek-chat');
  const single = [model('openai', 'a', subscription), model('openai', 'b', subscription), model('openai', 'c', subscription)];
  expect(ids(single, 'fast')).toHaveLength(3);
});

test('the provider cap can pull a lower-tier model of another provider into the last slot, marked cross-tier', () => {
  const catalog = [
    model('openai', 'f1', { outputPrice: 5 }),
    model('openai', 'f2', { outputPrice: 6 }),
    model('openai', 'f3', { outputPrice: 7 }),
    model('deepseek', 'e1', { outputPrice: 1 }),
  ];
  const route = rankCandidates(catalog, NO_HEALTH, 'fast', NOW);
  expect(route.map((candidate) => [`${candidate.providerId}/${candidate.modelId}`, candidate.crossTier])).toEqual([
    ['openai/f1', false],
    ['openai/f2', false],
    ['deepseek/e1', true],
  ]);
});

test('after three refusals a provider ranks its untried models last but keeps models that answered', () => {
  // Issue #1 follow-up: the ChatGPT subscription serves only some catalog models, so each new task
  // still spent two attempts on untried OpenAI models before reaching another provider.
  const subscription = { outputPrice: undefined, subscription: true };
  const catalog = [
    model('openai', 'untried-a', subscription),
    model('openai', 'untried-b', subscription),
    model('openai', 'answered', subscription),
    model('minimax', 'm-fast', { outputPrice: 4 }),
    model('deepseek', 'd-fast', { outputPrice: 5 }),
  ];
  const hourAgo = new Date(NOW.getTime() - 60 * 60_000).toISOString();
  const refused = (modelId: string) => [`openai/${modelId}`, { lastFailureAt: hourAgo, reason: 'model_unavailable' as const }];
  const threeRefusals: HealthSnapshot = {
    failures: Object.fromEntries([refused('r1'), refused('r2'), refused('r3')]),
    needsReauth: new Set(),
    served: { 'openai/answered': { lastSuccessAt: hourAgo } },
  };
  expect(ids(catalog, 'fast', threeRefusals)).toEqual(['openai/answered', 'minimax/m-fast', 'deepseek/d-fast']);
  const twoRefusals: HealthSnapshot = { ...threeRefusals, failures: Object.fromEntries([refused('r1'), refused('r2')]) };
  expect(ids(catalog, 'fast', twoRefusals)[0]).toBe('openai/answered');
  expect(ids(catalog, 'fast', twoRefusals)).toContain('openai/untried-a');
});

test('distrust lifts once the refusals are older than the refused-model window', () => {
  const subscription = { outputPrice: undefined, subscription: true };
  const catalog = [model('openai', 'untried', subscription), model('minimax', 'm-fast', { outputPrice: 4 })];
  const dayAgo = new Date(NOW.getTime() - 25 * 60 * 60_000).toISOString();
  const old = { lastFailureAt: dayAgo, reason: 'model_unavailable' as const };
  const failures = { 'openai/r1': old, 'openai/r2': old, 'openai/r3': old };
  const expired: HealthSnapshot = { failures, needsReauth: new Set(), served: {} };
  expect(ids(catalog, 'fast', expired)).toEqual(['openai/untried', 'minimax/m-fast']);
});

test('a MiniMax key alone routes strong to the newest generation, not the pricier speed variant', () => {
  // Pi 1.1.0 prices every MiniMax model under the strong band, so strong is filled from lower tiers.
  const catalog = [
    model('minimax-cn', 'MiniMax-M2.7', { reasoning: true, outputPrice: 1.2 }),
    model('minimax-cn', 'MiniMax-M2.7-highspeed', { reasoning: true, outputPrice: 2.4 }),
    model('minimax-cn', 'MiniMax-M3', { reasoning: true, outputPrice: 1.2 }),
  ];
  expect(ids(catalog, 'strong')).toEqual([
    'minimax-cn/MiniMax-M3',
    'minimax-cn/MiniMax-M2.7-highspeed',
    'minimax-cn/MiniMax-M2.7',
  ]);
  expect(ids(catalog, 'fast')[0]).toBe('minimax-cn/MiniMax-M2.7-highspeed');
  expect(ids(catalog, 'economy')).toEqual([
    'minimax-cn/MiniMax-M3',
    'minimax-cn/MiniMax-M2.7',
    'minimax-cn/MiniMax-M2.7-highspeed',
  ]);
});

test('strong prefers the newest generation of a provider family over a pricier older one', () => {
  const catalog = [
    model('a', 'claude-opus-4-1', { reasoning: true, outputPrice: 75 }),
    model('a', 'claude-opus-4-5', { reasoning: true, outputPrice: 25 }),
    model('b', 'other-strong', { reasoning: true, outputPrice: 40 }),
  ];
  expect(ids(catalog, 'strong')).toEqual(['b/other-strong', 'a/claude-opus-4-5', 'a/claude-opus-4-1']);
});

test('fast and economy stay price-first and use the newer generation only to break a price tie', () => {
  const catalog = [
    model('a', 'grok-4.6', { outputPrice: 6 }),
    model('a', 'grok-4.3', { outputPrice: 6 }),
    model('a', 'grok-4.5', { outputPrice: 5 }),
  ];
  expect(ids(catalog, 'fast')).toEqual(['a/grok-4.5', 'a/grok-4.6', 'a/grok-4.3']);
});

test('a generation or speed variant is only compared within the same provider and family', () => {
  const catalog = [
    model('a', 'family-2-flash', { outputPrice: 9 }),
    model('a', 'other-3', { outputPrice: 1 }),
    model('b', 'family-3', { outputPrice: 1 }),
  ];
  expect(ids(catalog, 'strong')[0]).toBe('a/family-2-flash');
});

test('release dates and parameter sizes in ids are not read as generations', () => {
  const strong = (modelId: string, outputPrice: number) => model('mistral', modelId, { reasoning: true, outputPrice });
  const dated = [strong('mistral-medium-3.5', 30), strong('mistral-medium-2604', 20)];
  expect(ids(dated, 'strong')).toEqual(['mistral/mistral-medium-3.5', 'mistral/mistral-medium-2604']);
  const sized = [strong('ministral-3b', 50), strong('ministral-14b', 20)];
  expect(ids(sized, 'strong')).toEqual(['mistral/ministral-3b', 'mistral/ministral-14b']);
});

const FREE_MODEL = model('dailybot-free', 'dailybot-free', { outputPrice: 1.2, reasoning: true });
const TIERS: readonly Tier[] = ['strong', 'fast', 'economy'];

test('own models outrank the free model in every tier', () => {
  const own = model('openai', 'gpt-x', { outputPrice: 10 });
  for (const tier of TIERS) expect(ids([FREE_MODEL, own], tier)).toEqual(['openai/gpt-x']);
});

test('enterprise authorization never displaces a personal model and precedes the legacy free fallback', () => {
  const enterprise = model('dailybot-enterprise', 'gpt-6.1-terra', { outputPrice: undefined });
  const own = model('openai', 'gpt-x', { outputPrice: 10 });
  for (const tier of TIERS) {
    expect(ids([FREE_MODEL, enterprise, own], tier)).toEqual(['openai/gpt-x']);
    expect(ids([FREE_MODEL, enterprise], tier)).toEqual(['dailybot-enterprise/gpt-6.1-terra']);
    expect(ids([FREE_MODEL, enterprise], tier, { failures: {}, needsReauth: new Set(['dailybot-enterprise']) }))
      .toEqual(['dailybot-free/dailybot-free']);
  }
});

test('free model fills every tier when nothing else is connected', () => {
  for (const tier of TIERS) {
    expect(rankCandidates([FREE_MODEL], NO_HEALTH, tier, NOW)).toEqual([
      { providerId: 'dailybot-free', modelId: 'dailybot-free', subscription: false, crossTier: false },
    ]);
  }
});

test('own provider needing reauth lets the free model in', () => {
  const own = model('openai', 'gpt-x', { outputPrice: 10 });
  const ownRevoked: HealthSnapshot = { failures: {}, needsReauth: new Set(['openai']) };
  for (const tier of TIERS) expect(ids([FREE_MODEL, own], tier, ownRevoked)).toEqual(['dailybot-free/dailybot-free']);
  const bothRevoked: HealthSnapshot = { failures: {}, needsReauth: new Set(['openai', 'dailybot-free']) };
  expect(ids([FREE_MODEL, own], 'fast', bothRevoked)).toEqual([]);
});
