import type { TaskRecord } from '../../contracts/domain.js';
import { delegationIntent } from '../../bots/delegation-intent.js';
import { FREE_PROVIDER_ID } from '../free-model.js';
import { ENTERPRISE_PROVIDER_ID } from '../enterprise.js';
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

export type ModelPreference = Pick<RouteCandidate, 'providerId' | 'modelId'>;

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
export const ROUTING_POLICY_VERSION = 8;

const CJK_CHARS_PER_TOKEN = 2;
const DATED_SUFFIX_PATTERN = /-(?:\d{8}|\d{4}-\d{2}-\d{2})$/u;
// A version in an id: `m2.7`, `5.4`, or Anthropic's `4-5`. Four-digit runs are release dates (`2604`) and
// numbers followed by a letter are sizes (`14b`, `8x22b`), not generations.
const GENERATION_PATTERN = /(?<![\d.])\d{1,3}(?:\.\d+)*(?:-\d(?=-|$))?(?![\d.a-z])/u;
const SPEED_VARIANT_PATTERN = /-(?:highspeed|ultraspeed|flash|lite|turbo|mini|nano|instant|fast)(?=-|$)/gu;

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
  /computer-use/iu,
  /(?:^|\/)auto(?:-|$)/iu,
  /(?:^|-)router(?:-|$)/iu,
];
const OTHER_CHARS_PER_TOKEN = 4;

export const AGGREGATOR_PROVIDERS: ReadonlySet<string> = new Set([
  'openrouter',
  'magpie',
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

// Lower tier first, then higher. Strong ranks both lower tiers together (see rankCandidates).
const FILL_ORDER: Record<Tier, Tier[]> = {
  strong: ['fast', 'economy'],
  fast: ['economy', 'strong'],
  economy: ['fast', 'strong'],
};

export function tierOf(model: CatalogModel): Tier | undefined {
  const price = model.outputPrice;
  // Gateway metadata can omit a premium model's price; unknown must not be a cheap route.
  if (model.providerId === 'magpie' && price === undefined) return 'strong';
  if (price !== undefined && !Number.isFinite(price)) return undefined;
  // Preserve legacy provider behavior; Magpie has no confirmed subscription cost boundary.
  if (price === undefined && !model.subscription) return 'economy';
  if (price === undefined) return model.reasoning ? 'strong' : 'fast';
  // Negative prices are catalog sentinels (e.g. router ids), not real costs.
  if (price < 0 || price > STRONG_MAX_OUTPUT_PRICE) return undefined;
  if (price <= ECONOMY_MAX_OUTPUT_PRICE) return 'economy';
  if (price <= FAST_MAX_OUTPUT_PRICE) return 'fast';
  return model.providerId === 'magpie' || model.reasoning ? 'strong' : 'fast';
}

export function classifyTask(task: TaskRecord): Tier {
  if (task.origin === 'summary' || task.origin === 'reply') return 'economy';
  if (task.origin === 'delegation') return 'strong';
  const isMainHandoff = (task.origin ?? 'chat') === 'chat' && task.botSnapshot.isMain && delegationIntent(task.prompt);
  if (isMainHandoff && (task.delegationContext?.length ?? 0) > 0) return 'strong';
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
  for (const memory of task.memoryContext ?? []) parts.push(memory.content, memory.when ?? '');
  return Math.ceil(tokensOf(parts.join('')));
}

function sameModelKey(modelId: string): string {
  const withoutPrefix = modelId.slice(modelId.indexOf('/') + 1);
  return withoutPrefix.replace(DATED_SUFFIX_PATTERN, '').toLowerCase();
}

interface Generation {
  family: string;
  base: string;
  version: number[];
  variant: boolean;
}

function generationOf(model: CatalogModel): Generation {
  const id = sameModelKey(model.modelId);
  const match = GENERATION_PATTERN.exec(id);
  const family = match ? `${id.slice(0, match.index)}#${id.slice(match.index + match[0].length)}` : id;
  const base = family.replace(SPEED_VARIANT_PATTERN, '');
  const version = match ? match[0].split(/[.-]/u).map(Number) : [];
  return { family, base, version, variant: base !== family };
}

function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

// Price stands in for capability across providers, but within one provider's family a newer full model
// (MiniMax-M3 over M2.7) or the full model a speed variant is cut from (M2.7 over M2.7-highspeed) is the
// stronger choice even when the catalog prices it the same or lower.
function supersededModels(models: readonly CatalogModel[]): ReadonlySet<CatalogModel> {
  const generations = new Map(models.map((model) => [model, generationOf(model)]));
  const superseded = new Set<CatalogModel>();
  for (const [model, own] of generations) {
    for (const [other, newer] of generations) {
      if (other === model || other.providerId !== model.providerId || newer.variant || newer.base !== own.base) continue;
      if (own.version.length === 0 || newer.version.length === 0) continue;
      const order = compareVersions(newer.version, own.version);
      if (order > 0 || (order === 0 && own.variant)) superseded.add(model);
    }
  }
  return superseded;
}

export function suitableForChat(model: CatalogModel): boolean {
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

function rankGroup(
  models: readonly CatalogModel[],
  health: HealthSnapshot,
  tier: Tier,
  sources: readonly Tier[],
  superseded: ReadonlySet<CatalogModel>,
  now: Date,
): CatalogModel[] {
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
  const older = (model: CatalogModel): number => (superseded.has(model) ? 1 : 0);
  const sourceIndex = (model: CatalogModel): number => sources.indexOf(tierOf(model) ?? tier);
  const key = (model: CatalogModel): string => `${model.providerId}/${model.modelId}`;
  return models
    .filter((model) => {
      const own = tierOf(model);
      return own !== undefined && sources.includes(own);
    })
    .sort((a, b) => {
      if (unhealthy(a) !== unhealthy(b)) return unhealthy(a) ? 1 : -1;
      // Strong wants the most capable model, so a newer generation outranks price and the filling tier.
      if (tier === 'strong' && older(a) !== older(b)) return older(a) - older(b);
      if (sourceIndex(a) !== sourceIndex(b)) return sourceIndex(a) - sourceIndex(b);
      if (a.subscription !== b.subscription) return a.subscription ? -1 : 1;
      // Strong prefers the dearer model even when filling from a lower tier; the others prefer the cheaper one.
      const direction = tier === 'strong' ? -1 : 1;
      if ((a.outputPrice === undefined) !== (b.outputPrice === undefined)) return a.outputPrice === undefined ? 1 : -1;
      const priceDiff = ((a.outputPrice ?? 0) - (b.outputPrice ?? 0)) * direction;
      if (priceDiff !== 0) return priceDiff;
      if (older(a) !== older(b)) return older(a) - older(b);
      return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
    });
}

// The built-in free model is a last resort: it is offered only when none of the user's own models can serve
// the tier, and then alone, in any tier, so it never takes a slot from a model the user connected.
export function rankCandidates(
  models: readonly CatalogModel[],
  health: HealthSnapshot,
  tier: Tier,
  now: Date,
): RouteCandidate[] {
  const own = rankOwnModels(models.filter(model =>
    model.providerId !== FREE_PROVIDER_ID && model.providerId !== ENTERPRISE_PROVIDER_ID), health, tier, now);
  if (own.length > 0) return own;
  const enterprise = models.find(model => model.providerId === ENTERPRISE_PROVIDER_ID);
  if (enterprise && !health.needsReauth.has(ENTERPRISE_PROVIDER_ID)) {
    return [{ providerId: enterprise.providerId, modelId: enterprise.modelId, subscription: false, crossTier: false }];
  }
  const free = models.find((model) => model.providerId === FREE_PROVIDER_ID);
  if (!free || health.needsReauth.has(FREE_PROVIDER_ID)) return [];
  return [{ providerId: free.providerId, modelId: free.modelId, subscription: free.subscription, crossTier: false }];
}

function rankOwnModels(
  models: readonly CatalogModel[],
  health: HealthSnapshot,
  tier: Tier,
  now: Date,
): RouteCandidate[] {
  const connected = models.filter((model) => !health.needsReauth.has(model.providerId) && suitableForChat(model));
  const usable = dropShadowedAggregators(dedupeAliases(connected));
  const superseded = supersededModels(usable);
  // Strong fills from both lower tiers at once so a newer generation can outrank a pricier older one.
  const groups: Tier[][] = tier === 'strong'
    ? [['strong'], [...FILL_ORDER.strong]]
    : [[tier], ...FILL_ORDER[tier].map((source) => [source])];
  const ranked: RouteCandidate[] = [];
  for (const sources of groups) {
    for (const model of rankGroup(usable, health, tier, sources, superseded, now)) {
      ranked.push({
        providerId: model.providerId,
        modelId: model.modelId,
        subscription: model.subscription,
        crossTier: tierOf(model) !== tier,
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
