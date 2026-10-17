import type { TaskRecord } from '../../contracts/domain.js';
import { delegationIntent } from '../../bots/delegation-intent.js';
import type { FallbackReason } from './failures.js';

export type Tier = 'strong' | 'fast' | 'economy';

export interface CatalogModel {
  providerId: string;
  modelId: string;
  name: string;
  reasoning: boolean;
  contextWindow: number;
  outputPrice: number | undefined;
  subscription: boolean;
}

export interface RouteCandidate {
  providerId: string;
  modelId: string;
  subscription: boolean;
  crossTier: boolean;
}

export interface ModelRoute {
  tier: Tier;
  candidates: RouteCandidate[];
  policyVersion: number;
  routedAt: string;
}

export interface HealthSnapshot {
  failures: Record<string, { lastFailureAt: string; reason?: FallbackReason }>;
  needsReauth: ReadonlySet<string>;
  /** Models that have answered for the current credential; absent in snapshots built before this was tracked. */
  served?: Record<string, { lastSuccessAt: string }>;
}

export const ECONOMY_MAX_OUTPUT_PRICE = 2;
export const FAST_MAX_OUTPUT_PRICE = 15;
export const STRONG_MAX_OUTPUT_PRICE = 80;
export const HEALTH_WINDOW_MS = 15 * 60_000;
// A provider refusing a model for this credential (e.g. outside a subscription plan) will keep refusing it.
export const REFUSED_MODEL_WINDOW_MS = 24 * 60 * 60_000;
// After this many distinct refusals, a provider's catalog is not a reliable list of what it serves.
export const REFUSALS_BEFORE_DISTRUST = 3;
export const MAX_ROUTE_CANDIDATES = 3;
// Leaves a slot for another provider, so one provider's refusals cannot use up every attempt.
export const MAX_CANDIDATES_PER_PROVIDER = 2;
export const ROUTING_POLICY_VERSION = 4;

const CJK_CHARS_PER_TOKEN = 2;
const DATED_SUFFIX_PATTERN = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/u;

// Catalog entries that cannot answer an ordinary chat turn, or that pick a model themselves.
export const UNSUITABLE_MODEL_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)o\d+-pro(?:-|$)/iu,
  /deep-research/iu,
  /realtime/iu,
  /audio/iu,
  /(?:^|[-/])tts(?:-|$)/iu,
  /transcribe/iu,
  /image/iu,
  /embedding/iu,
  /moderation/iu,
  /search-preview/iu,
  /(?:^|\/)auto(?:-|$)/iu,
  /(?:^|-)router(?:-|$)/iu,
];
const OTHER_CHARS_PER_TOKEN = 4;

export const AGGREGATOR_PROVIDERS: ReadonlySet<string> = new Set([
  'openrouter',
  'vercel-ai-gateway',
  'cloudflare-ai-gateway',
  'opencode',
  'opencode-go',
  'all',
  'radius',
  'together',
  'huggingface',
  'baseten',
  'fireworks',
  'github-copilot',
  'amazon-bedrock',
  'azure',
  'google-vertex',
]);

// Lower tier first, then higher: cheaper fallbacks are tried before more expensive ones.
const FILL_ORDER: Record<Tier, Tier[]> = {
  strong: ['fast', 'economy'],
  fast: ['economy', 'strong'],
  economy: ['fast', 'strong'],
};

export function tierOf(model: CatalogModel): Tier | undefined {
  const price = model.outputPrice;
  // Without a price only a subscription bounds the cost, so other unpriced models stay in economy.
  if (price === undefined && !model.subscription) return 'economy';
  if (price === undefined) return model.reasoning ? 'strong' : 'fast';
  // Negative prices are catalog sentinels (e.g. router ids), not real costs.
  if (price < 0 || price > STRONG_MAX_OUTPUT_PRICE) return undefined;
  if (price <= ECONOMY_MAX_OUTPUT_PRICE) return 'economy';
  if (price <= FAST_MAX_OUTPUT_PRICE) return 'fast';
  return model.reasoning ? 'strong' : 'fast';
}

export function classifyTask(task: TaskRecord): Tier {
  if (task.origin === 'summary' || task.origin === 'reply') return 'economy';
  if (task.origin === 'delegation') return 'strong';
  const isMainHandoff = (task.origin ?? 'chat') === 'chat' && task.botSnapshot.isMain && delegationIntent(task.prompt);
  if (isMainHandoff && (task.delegationContext?.length ?? 0) > 0) return 'strong';
  if (task.capabilities?.web) return 'strong';
  return 'fast';
}

function tokensOf(text: string): number {
  const cjk = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const other = text.length - cjk;
  return cjk / CJK_CHARS_PER_TOKEN + other / OTHER_CHARS_PER_TOKEN;
}

export function estimateInputTokens(task: TaskRecord): number {
  const parts = [task.prompt, ...task.history.map((entry) => entry.content)];
  if (task.summarySnapshot) parts.push(task.summarySnapshot.content);
  for (const note of task.librarySnapshot ?? []) parts.push(note.title);
  for (const note of task.libraryContext ?? []) parts.push(note.title, note.content);
  return Math.ceil(tokensOf(parts.join('')));
}

function sameModelKey(modelId: string): string {
  const withoutPrefix = modelId.slice(modelId.indexOf('/') + 1);
  return withoutPrefix.replace(DATED_SUFFIX_PATTERN, '').toLowerCase();
}

function suitableForChat(model: CatalogModel): boolean {
  return !UNSUITABLE_MODEL_PATTERNS.some((pattern) => pattern.test(model.modelId));
}

// Undated aliases win; among dated snapshots the newest id is kept.
function preferredAlias(current: CatalogModel, next: CatalogModel): CatalogModel {
  const currentDated = DATED_SUFFIX_PATTERN.test(current.modelId);
  const nextDated = DATED_SUFFIX_PATTERN.test(next.modelId);
  if (currentDated !== nextDated) return currentDated ? next : current;
  return next.modelId > current.modelId ? next : current;
}

function dedupeAliases(models: readonly CatalogModel[]): CatalogModel[] {
  const kept = new Map<string, CatalogModel>();
  for (const model of models) {
    const key = `${model.providerId}/${sameModelKey(model.modelId)}`;
    const current = kept.get(key);
    kept.set(key, current ? preferredAlias(current, model) : model);
  }
  return [...kept.values()];
}

function dropShadowedAggregators(models: readonly CatalogModel[]): CatalogModel[] {
  const directKeys = new Set<string>();
  for (const model of models) {
    if (!AGGREGATOR_PROVIDERS.has(model.providerId)) directKeys.add(sameModelKey(model.modelId));
  }
  return models.filter((model) => {
    if (!AGGREGATOR_PROVIDERS.has(model.providerId)) return true;
    return !directKeys.has(sameModelKey(model.modelId));
  });
}

function recentRefusalsByProvider(health: HealthSnapshot, now: Date): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [key, failure] of Object.entries(health.failures)) {
    if (failure.reason !== 'model_unavailable') continue;
    if (now.getTime() - Date.parse(failure.lastFailureAt) >= REFUSED_MODEL_WINDOW_MS) continue;
    const providerId = key.slice(0, key.indexOf('/'));
    counts.set(providerId, (counts.get(providerId) ?? 0) + 1);
  }
  return counts;
}

function rankTier(models: readonly CatalogModel[], health: HealthSnapshot, tier: Tier, now: Date): CatalogModel[] {
  const refusals = recentRefusalsByProvider(health, now);
  const unhealthy = (model: CatalogModel): boolean => {
    const key = `${model.providerId}/${model.modelId}`;
    const failure = health.failures[key];
    if (failure !== undefined) {
      const window = failure.reason === 'model_unavailable' ? REFUSED_MODEL_WINDOW_MS : HEALTH_WINDOW_MS;
      if (now.getTime() - Date.parse(failure.lastFailureAt) < window) return true;
    }
    // A provider that keeps refusing models is only trusted for the models it has actually served.
    const distrusted = (refusals.get(model.providerId) ?? 0) >= REFUSALS_BEFORE_DISTRUST;
    return distrusted && health.served?.[key] === undefined;
  };
  const direction = tier === 'strong' ? -1 : 1;
  const key = (model: CatalogModel): string => `${model.providerId}/${model.modelId}`;
  return models
    .filter((model) => tierOf(model) === tier)
    .sort((a, b) => {
      if (unhealthy(a) !== unhealthy(b)) return unhealthy(a) ? 1 : -1;
      if (a.subscription !== b.subscription) return a.subscription ? -1 : 1;
      const priceDiff = ((a.outputPrice ?? 0) - (b.outputPrice ?? 0)) * direction;
      if (priceDiff !== 0) return priceDiff;
      return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
    });
}

export function rankCandidates(
  models: readonly CatalogModel[],
  health: HealthSnapshot,
  tier: Tier,
  now: Date,
): RouteCandidate[] {
  const connected = models.filter((model) => !health.needsReauth.has(model.providerId) && suitableForChat(model));
  const usable = dropShadowedAggregators(dedupeAliases(connected));
  const ranked: RouteCandidate[] = [];
  for (const source of [tier, ...FILL_ORDER[tier]]) {
    for (const model of rankTier(usable, health, source, now)) {
      ranked.push({
        providerId: model.providerId,
        modelId: model.modelId,
        subscription: model.subscription,
        crossTier: source !== tier,
      });
    }
  }
  return spreadProviders(ranked);
}

// Keeps rank order but caps each provider while another provider still has a candidate left.
function spreadProviders(ranked: readonly RouteCandidate[]): RouteCandidate[] {
  const chosen: RouteCandidate[] = [];
  const skipped: RouteCandidate[] = [];
  const perProvider = new Map<string, number>();
  for (const candidate of ranked) {
    if (chosen.length === MAX_ROUTE_CANDIDATES) break;
    const count = perProvider.get(candidate.providerId) ?? 0;
    if (count >= MAX_CANDIDATES_PER_PROVIDER) {
      skipped.push(candidate);
      continue;
    }
    perProvider.set(candidate.providerId, count + 1);
    chosen.push(candidate);
  }
  for (const candidate of skipped) {
    if (chosen.length === MAX_ROUTE_CANDIDATES) break;
    chosen.push(candidate);
  }
  return chosen;
}
